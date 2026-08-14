import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  Business,
  BusinessPaymentStatus,
  BusinessStaff,
  BusinessStaffStatus,
  CashierMode,
  CashierShift,
  CashierShiftEvent,
  CashierShiftStatus,
  Category,
  Product,
} from './entities/business.entity';

type BusinessWritableFields = Omit<
  Business,
  | 'ownerUserIds'
  | 'products'
  | 'schedules'
  | 'productLimit'
  | 'createdAt'
  | 'updatedAt'
>;

export type CreateBusinessInput = Partial<BusinessWritableFields> & {
  ownerUserIds?: string[] | string | null;
  [key: string]: unknown;
};

export type UpdateBusinessInput = Partial<
  Omit<
    Business,
    'products' | 'schedules' | 'productLimit' | 'createdAt' | 'updatedAt'
  >
> &
  Record<string, unknown>;

export type CreateBusinessStaffInput = Partial<
  Omit<BusinessStaff, 'createdAt' | 'updatedAt' | 'deletedAt'>
> &
  Record<string, unknown>;

export type UpdateBusinessStaffInput = Partial<
  Omit<BusinessStaff, 'createdAt' | 'updatedAt' | 'deletedAt'>
> &
  Record<string, unknown>;

export type CreateCategoryInput = Partial<Omit<Category, 'products'>> &
  Record<string, unknown>;

type ProductWritableFields = Omit<
  Product,
  | 'business'
  | 'category'
  | 'keywords'
  | 'stock'
  | 'price'
  | 'createdAt'
  | 'updatedAt'
>;

export type ProductWriteInput = Partial<ProductWritableFields> & {
  businessId?: string;
  business?: Pick<Partial<Business>, 'id'>;
  category?: Pick<Partial<Category>, 'name'>;
  keywords?: unknown[];
  stock?: number | string | null;
  price?: number | string;
  [key: string]: unknown;
};

export interface CashierActionInput {
  businessId: string;
  cashierId: string;
  shiftId?: string;
  actionType: string;
  orderId?: string;
  withinSchedule?: boolean;
  partnerAuthorized?: boolean;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class BusinessService implements OnModuleInit {
  constructor(
    @InjectRepository(Business)
    private businessRepository: Repository<Business>,

    @InjectRepository(Category)
    private categoryRepository: Repository<Category>,

    @InjectRepository(Product)
    private productRepository: Repository<Product>,

    @InjectRepository(BusinessStaff)
    private staffRepository: Repository<BusinessStaff>,

    @InjectRepository(CashierShift)
    private shiftRepository: Repository<CashierShift>,

    @InjectRepository(CashierShiftEvent)
    private shiftEventRepository: Repository<CashierShiftEvent>,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.pruneOrphanBusinesses();
  }

  async findAllBusinesses(): Promise<Business[]> {
    await this.pruneOrphanBusinesses();
    return this.businessRepository.find({
      relations: { schedules: true },
    });
  }

  async findActiveBusinesses(): Promise<Business[]> {
    await this.pruneOrphanBusinesses();
    const businesses = await this.businessRepository.find({
      where: { isActive: true, isApproved: true },
      relations: { schedules: true },
    });

    return businesses.map((business) => ({
      ...business,
      iconKey:
        business.iconKey && business.iconKey !== 'other'
          ? business.iconKey
          : this.iconKeyFor(business.category),
    }));
  }

  async findBusinessById(id: string): Promise<Business | null> {
    await this.pruneOrphanBusinesses();
    return this.businessRepository.findOne({
      where: { id },
      relations: {
        products: {
          category: true,
        },
        schedules: true,
      },
    });
  }

  async createBusiness(data: CreateBusinessInput): Promise<Business> {
    const businessData = { ...data };
    delete businessData.productLimit;
    const ownerUserIds = Array.isArray(data.ownerUserIds)
      ? data.ownerUserIds.filter(Boolean)
      : data.ownerUserIds
        ? [data.ownerUserIds]
        : [];
    if (!(await this.allUsersExist(ownerUserIds))) {
      throw new BadRequestException(
        'El negocio requiere al menos una cuenta propietaria existente.',
      );
    }
    const businessTypeCode = await this.resolveBusinessTypeCode(
      data.businessTypeCode,
      data.category,
    );
    const business: Business = Object.assign(new Business(), {
      ...businessData,
      ownerUserIds,
      businessTypeCode,
      acceptsRequests: data.acceptsRequests ?? true,
      usesMenuOverride:
        data.usesMenuOverride ?? this.isMenuCategory(data.category ?? ''),
      isOpen: data.isOpen ?? true,
      isActive: data.isActive ?? true,
      isApproved: data.isApproved ?? true,
      isPharmacyAuthorized: data.isPharmacyAuthorized ?? false,
      iconKey: data.iconKey || this.iconKeyFor(data.category ?? ''),
      imageUrl: data.imageUrl ?? '',
      mainImagePath: data.mainImagePath ?? '',
      referenceImagePath: data.referenceImagePath ?? '',
      deliveryTime: data.deliveryTime || '30-45 min',
      preparationTime: data.preparationTime || '25 min',
    });

    return this.businessRepository.save(business);
  }

  private async allUsersExist(userIds: string[]): Promise<boolean> {
    if (userIds.length === 0) return false;
    const rows: Array<{ count: string }> = await this.businessRepository.query(
      'SELECT COUNT(*)::text AS count FROM users WHERE id::text = ANY($1::text[])',
      [userIds],
    );
    return Number(rows[0]?.count ?? 0) === new Set(userIds).size;
  }

  private async pruneOrphanBusinesses(): Promise<void> {
    await this.businessRepository.manager.transaction(async (manager) => {
      const rows: Array<{ id: string }> = await manager.query(`
        SELECT b.id
        FROM businesses b
        WHERE NULLIF(BTRIM(b."ownerUserIds"), '') IS NULL
           OR NOT EXISTS (
             SELECT 1
             FROM unnest(string_to_array(b."ownerUserIds", ',')) owner_id
             JOIN users u ON u.id::text = BTRIM(owner_id)
           )
      `);
      const ids = rows.map((row) => row.id);
      if (ids.length === 0) return;

      await manager.query(
        'DELETE FROM cashier_shift_events WHERE "businessId"::text = ANY($1::text[])',
        [ids],
      );
      await manager.query(
        'DELETE FROM cashier_shifts WHERE "businessId"::text = ANY($1::text[])',
        [ids],
      );
      await manager.query(
        'DELETE FROM business_staff WHERE "businessId"::text = ANY($1::text[])',
        [ids],
      );
      await manager.query(
        'DELETE FROM products WHERE "businessId"::text = ANY($1::text[])',
        [ids],
      );
      await manager.query(
        'DELETE FROM business_schedules WHERE "businessId"::text = ANY($1::text[])',
        [ids],
      );
      await manager.query(
        'DELETE FROM businesses WHERE id::text = ANY($1::text[])',
        [ids],
      );
    });
  }

  async updateBusiness(
    id: string,
    data: UpdateBusinessInput,
  ): Promise<Business | null> {
    const allowed = [
      'name',
      'category',
      'businessTypeCode',
      'description',
      'address',
      'zone',
      'deliveryTime',
      'preparationTime',
      'isOpen',
      'acceptsRequests',
      'usesMenuOverride',
      'isActive',
      'isApproved',
      'isPharmacyAuthorized',
      'imageUrl',
      'mainImagePath',
      'referenceImagePath',
      'latitude',
      'longitude',
      'paymentStatus',
      'monthlyBaseFee',
      'monthlyAddonsFee',
      'cashierMode',
    ];
    const patch: Partial<Business> = {};
    Object.assign(patch, this.pickRecordFields(data, allowed));

    const categoryTouched = Object.prototype.hasOwnProperty.call(
      data,
      'category',
    );
    const businessTypeTouched = Object.prototype.hasOwnProperty.call(
      data,
      'businessTypeCode',
    );
    if (categoryTouched || businessTypeTouched) {
      const current = await this.businessRepository.findOneBy({ id });
      if (!current) return null;
      const inferredRepairsType = this.repairsToolsCategory(
        data.category ?? current.category,
      );
      if (businessTypeTouched || inferredRepairsType) {
        patch.businessTypeCode = await this.resolveBusinessTypeCode(
          businessTypeTouched ? data.businessTypeCode : undefined,
          data.category ?? current.category,
        );
      }
    }

    await this.businessRepository.update(id, patch);
    return this.findBusinessById(id);
  }

  private async resolveBusinessTypeCode(
    requested: unknown,
    category: unknown,
  ): Promise<string | null> {
    const supplied = this.scalarString(requested).trim();
    const inferred =
      !supplied && this.repairsToolsCategory(category) ? 'REPAIRS_TOOLS' : '';
    const code = this.businessTypeAlias(supplied, category) || inferred;
    if (!code) return null;
    if (!/^[A-Z][A-Z0-9_]{1,59}$/.test(code)) {
      throw new BadRequestException('El tipo de negocio no es válido.');
    }
    const rows: Array<{ code: string }> = await this.businessRepository.query(
      `SELECT code
       FROM business_type_definitions
       WHERE code = $1 AND "isActive" = true
       LIMIT 1`,
      [code],
    );
    if (!rows[0]) {
      throw new BadRequestException(
        'El tipo de negocio no existe o está inactivo.',
      );
    }
    return rows[0].code;
  }

  private businessTypeAlias(requested: unknown, category: unknown): string {
    const aliases: Record<string, string> = {
      RESTAURANTE: 'RESTAURANTS',
      RESTAURANTES: 'RESTAURANTS',
      RESTAURANT: 'RESTAURANTS',
      RESTAURANTS: 'RESTAURANTS',
      PASTELERIA: 'PASTRY',
      PASTELERIAS: 'PASTRY',
      PASTRY: 'PASTRY',
      REPUESTOS_Y_HERRAMIENTAS: 'REPAIRS_TOOLS',
      FERRETERIA: 'REPAIRS_TOOLS',
      FERRETERIAS: 'REPAIRS_TOOLS',
      REPAIRS_TOOLS: 'REPAIRS_TOOLS',
      FARMACIA: 'PHARMACY',
      FARMACIAS: 'PHARMACY',
      PHARMACY: 'PHARMACY',
      MERCADO: 'MARKETS',
      MERCADOS: 'MARKETS',
      MARKET: 'MARKETS',
      MARKETS: 'MARKETS',
      MASCOTA: 'PETS',
      MASCOTAS: 'PETS',
      PETS: 'PETS',
      LICORERIA: 'LIQUOR',
      LICORERIAS: 'LIQUOR',
      LIQUOR: 'LIQUOR',
    };
    const supplied = this.normalizedBusinessTypeValue(requested);
    const fromCategory = this.normalizedBusinessTypeValue(category);
    return aliases[supplied] ?? aliases[fromCategory] ?? supplied;
  }

  private normalizedBusinessTypeValue(value: unknown): string {
    return this.scalarString(value)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
  }

  private repairsToolsCategory(value: unknown) {
    const normalized = this.scalarString(value)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLowerCase();
    return [
      'repuestos y herramientas',
      'repuesto y herramientas',
      'repuestos',
      'autorepuestos',
      'ferreteria',
      'ferreterias',
    ].includes(normalized);
  }

  async deleteBusiness(id: string): Promise<{ deleted: boolean }> {
    const result = await this.businessRepository.delete(id);
    return { deleted: (result.affected ?? 0) > 0 };
  }

  async createStaff(data: CreateBusinessStaffInput): Promise<BusinessStaff> {
    const staff: BusinessStaff = Object.assign(new BusinessStaff(), {
      ...data,
      status: data.status ?? BusinessStaffStatus.ACTIVE,
    });

    return this.staffRepository.save(staff);
  }

  findStaffByBusiness(businessId: string): Promise<BusinessStaff[]> {
    return this.staffRepository.find({
      where: { businessId },
      order: { createdAt: 'DESC' },
    });
  }

  async updateStaff(
    id: string,
    data: UpdateBusinessStaffInput,
  ): Promise<BusinessStaff | null> {
    const allowed = ['name', 'phone', 'email', 'role', 'status', 'shift'];

    const patch: Partial<BusinessStaff> = {};
    Object.assign(patch, this.pickRecordFields(data, allowed));

    await this.staffRepository.update(id, patch);

    return this.staffRepository.findOneBy({ id });
  }

  async deleteStaff(
    id: string,
  ): Promise<{ deleted: boolean; userId?: string }> {
    const staff = await this.staffRepository.findOneBy({ id });

    if (!staff) return { deleted: false };

    await this.staffRepository.softDelete(id);

    return { deleted: true, userId: staff.userId };
  }

  findStaffById(id: string): Promise<BusinessStaff | null> {
    return this.staffRepository.findOneBy({ id });
  }

  async getCashierOperationalStatus(businessId: string, cashierId: string) {
    const staff = await this.staffRepository.findOneBy({
      id: cashierId,
      businessId,
    });
    if (!staff || staff.status !== BusinessStaffStatus.ACTIVE) {
      return { allowed: false, reason: 'Cajero inactivo o no registrado.' };
    }
    await this.expireOverdueShifts(businessId);
    const shift = await this.shiftRepository.findOne({
      where: {
        businessId,
        cashierId,
        status: CashierShiftStatus.ACTIVE,
      },
      order: { startedAt: 'DESC' },
    });
    if (!shift) {
      return {
        allowed: false,
        reason: 'Debes entrar en servicio con un turno vigente.',
        staff,
      };
    }
    const now = new Date();
    const withinSchedule =
      now >= new Date(shift.scheduledStartAt) &&
      now < new Date(shift.scheduledEndAt);
    if (!withinSchedule) {
      await this.expireShift(shift);
      return {
        allowed: false,
        reason: 'Tu horario laboral termino o aun no comenzo.',
        staff,
        shift: { ...shift, status: CashierShiftStatus.EXPIRED },
      };
    }
    return { allowed: true, staff, shift, withinSchedule: true };
  }

  async startCashierShift(businessId: string, cashierId: string) {
    const staff = await this.staffRepository.findOneBy({
      id: cashierId,
      businessId,
    });
    if (!staff || staff.status !== BusinessStaffStatus.ACTIVE) {
      return { started: false, reason: 'Cajero inactivo o no registrado.' };
    }
    const schedule = this.scheduleFor(staff.shift, new Date());
    if (!schedule) {
      return { started: false, reason: 'No tienes un horario asignado.' };
    }
    const now = new Date();
    if (now < schedule.start || now >= schedule.end) {
      return {
        started: false,
        reason: `Fuera de horario. Tu turno es ${schedule.label}.`,
        scheduledStartAt: schedule.start,
        scheduledEndAt: schedule.end,
      };
    }
    await this.expireOverdueShifts(businessId);
    const ownActive = await this.shiftRepository.findOneBy({
      businessId,
      cashierId,
      status: CashierShiftStatus.ACTIVE,
    });
    if (ownActive) return { started: true, shift: ownActive };

    const business = await this.businessRepository.findOneBy({
      id: businessId,
    });
    if ((business?.cashierMode ?? CashierMode.SINGLE) === CashierMode.SINGLE) {
      const other = await this.shiftRepository.findOne({
        where: {
          businessId,
          status: CashierShiftStatus.ACTIVE,
        },
        order: { startedAt: 'DESC' },
      });
      if (other) {
        return {
          started: false,
          reason: `Ya existe un cajero en servicio: ${other.cashierName}. Solicita relevo o pide al partner cerrar el turno anterior.`,
          activeCashier: other,
        };
      }
    }

    const shift = await this.shiftRepository.save(
      this.shiftRepository.create({
        businessId,
        cashierId,
        cashierName: staff.name,
        status: CashierShiftStatus.ACTIVE,
        scheduledStartAt: schedule.start,
        scheduledEndAt: schedule.end,
        startedAt: now,
      }),
    );
    await this.recordCashierAction({
      businessId,
      cashierId,
      shiftId: shift.id,
      actionType: 'SHIFT_STARTED',
      withinSchedule: true,
    });
    return { started: true, shift };
  }

  async closeOwnCashierShift(
    businessId: string,
    cashierId: string,
    reason?: string,
  ) {
    const shift = await this.shiftRepository.findOneBy({
      businessId,
      cashierId,
      status: CashierShiftStatus.ACTIVE,
    });
    if (!shift) return { closed: false, reason: 'No tienes un turno activo.' };
    const now = new Date();
    if (now < new Date(shift.scheduledEndAt)) {
      return {
        closed: false,
        reason: 'Solo puedes cerrar tu turno cuando termine tu horario.',
      };
    }
    shift.status = CashierShiftStatus.ENDED;
    shift.endedAt = now;
    shift.endedBy = cashierId;
    shift.endReason = reason ?? 'Cierre manual';
    await this.shiftRepository.save(shift);
    await this.recordCashierAction({
      businessId,
      cashierId,
      shiftId: shift.id,
      actionType: 'SHIFT_ENDED',
      withinSchedule: false,
    });
    return { closed: true, shift };
  }

  async forceCloseCashierShift(
    businessId: string,
    shiftId: string,
    partnerId: string,
    reason?: string,
  ) {
    const shift = await this.shiftRepository.findOneBy({
      id: shiftId,
      businessId,
    });
    if (!shift || shift.status !== CashierShiftStatus.ACTIVE) {
      return { closed: false, reason: 'El turno ya no esta activo.' };
    }
    shift.status = CashierShiftStatus.FORCE_CLOSED;
    shift.endedAt = new Date();
    shift.endedBy = partnerId;
    shift.endReason = reason ?? 'Cierre forzado por partner';
    shift.partnerAuthorized = true;
    await this.shiftRepository.save(shift);
    await this.recordCashierAction({
      businessId,
      cashierId: shift.cashierId,
      shiftId,
      actionType: 'SHIFT_FORCE_CLOSED',
      withinSchedule: this.isWithinShift(shift, new Date()),
      partnerAuthorized: true,
      metadata: { partnerId, reason },
    });
    return { closed: true, shift };
  }

  async extendCashierShift(
    businessId: string,
    shiftId: string,
    partnerId: string,
    newEndAt: string,
  ) {
    const shift = await this.shiftRepository.findOneBy({
      id: shiftId,
      businessId,
    });
    const end = new Date(newEndAt);
    if (!shift || !Number.isFinite(end.getTime())) {
      return { extended: false, reason: 'Turno o fecha invalida.' };
    }
    if (end <= new Date(shift.scheduledEndAt)) {
      return {
        extended: false,
        reason: 'La extension debe ampliar el horario.',
      };
    }
    shift.scheduledEndAt = end;
    shift.partnerAuthorized = true;
    if (shift.status === CashierShiftStatus.EXPIRED) {
      shift.status = CashierShiftStatus.ACTIVE;
      Object.assign(shift, { endedAt: null });
    }
    await this.shiftRepository.save(shift);
    await this.recordCashierAction({
      businessId,
      cashierId: shift.cashierId,
      shiftId,
      actionType: 'SHIFT_EXTENDED',
      withinSchedule: true,
      partnerAuthorized: true,
      metadata: { partnerId, newEndAt: end.toISOString() },
    });
    return { extended: true, shift };
  }

  async requestShiftAction(
    businessId: string,
    cashierId: string,
    actionType: 'HANDOVER_REQUESTED' | 'EXTENSION_REQUESTED',
  ) {
    const shift = await this.shiftRepository.findOne({
      where: {
        businessId,
        cashierId,
        status: In([CashierShiftStatus.ACTIVE, CashierShiftStatus.EXPIRED]),
      },
      order: { createdAt: 'DESC' },
    });
    if (actionType === 'EXTENSION_REQUESTED' && shift) {
      if (this.isWithinShift(shift, new Date())) {
        return {
          requested: false,
          reason: 'Solo puedes solicitar extension fuera de tu horario.',
          shift,
        };
      }
      shift.extensionRequestedAt = new Date();
      await this.shiftRepository.save(shift);
    }
    const event = await this.recordCashierAction({
      businessId,
      cashierId,
      shiftId: shift?.id,
      actionType,
      withinSchedule: shift ? this.isWithinShift(shift, new Date()) : false,
    });
    return { requested: true, event, shift };
  }

  async setCashierMode(businessId: string, mode: CashierMode) {
    await this.businessRepository.update(businessId, { cashierMode: mode });
    return this.businessRepository.findOneBy({ id: businessId });
  }

  async getCashierShifts(businessId: string) {
    await this.expireOverdueShifts(businessId);
    return this.shiftRepository.find({
      where: { businessId },
      order: { createdAt: 'DESC' },
      take: 100,
    });
  }

  getCashierEvents(businessId: string) {
    return this.shiftEventRepository.find({
      where: { businessId },
      order: { timestamp: 'DESC' },
      take: 300,
    });
  }

  recordCashierAction(data: CashierActionInput) {
    return this.shiftEventRepository.save(
      this.shiftEventRepository.create({
        ...data,
        withinSchedule: data.withinSchedule ?? true,
        partnerAuthorized: data.partnerAuthorized ?? false,
      }),
    );
  }

  private async expireOverdueShifts(businessId: string) {
    const shifts = await this.shiftRepository.findBy({
      businessId,
      status: CashierShiftStatus.ACTIVE,
    });
    const now = new Date();
    for (const shift of shifts) {
      if (now >= new Date(shift.scheduledEndAt)) await this.expireShift(shift);
    }
  }

  private async expireShift(shift: CashierShift) {
    if (shift.status !== CashierShiftStatus.ACTIVE) return;
    shift.status = CashierShiftStatus.EXPIRED;
    shift.endedAt = new Date();
    shift.endReason = 'Horario finalizado automaticamente';
    await this.shiftRepository.save(shift);
    await this.recordCashierAction({
      businessId: shift.businessId,
      cashierId: shift.cashierId,
      shiftId: shift.id,
      actionType: 'SHIFT_EXPIRED',
      withinSchedule: false,
    });
  }

  private isWithinShift(shift: CashierShift, now: Date) {
    return (
      now >= new Date(shift.scheduledStartAt) &&
      now < new Date(shift.scheduledEndAt)
    );
  }

  private scheduleFor(shift: string | null, now: Date) {
    const definitions: Record<string, [number, number, string]> = {
      morning: [8, 14, '08:00 - 14:00'],
      afternoon: [14, 20, '14:00 - 20:00'],
      night: [20, 28, '20:00 - 04:00'],
      fullTime: [8, 20, '08:00 - 20:00'],
    };
    const definition = definitions[shift ?? ''];
    if (!definition) return null;
    let dayOffset = 0;
    const localHour = this.boliviaParts(now).hour;
    if (shift === 'night' && localHour < 4) dayOffset = -1;
    const start = this.boliviaDate(definition[0], dayOffset);
    const end = this.boliviaDate(
      definition[1] % 24,
      dayOffset + (definition[1] >= 24 ? 1 : 0),
    );
    return { start, end, label: definition[2] };
  }

  private boliviaParts(date: Date) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/La_Paz',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const value = (type: string) =>
      Number(parts.find((part) => part.type === type)?.value ?? 0);
    return {
      year: value('year'),
      month: value('month'),
      day: value('day'),
      hour: value('hour'),
    };
  }

  private boliviaDate(hour: number, dayOffset: number) {
    const parts = this.boliviaParts(new Date());
    return new Date(
      Date.UTC(parts.year, parts.month - 1, parts.day + dayOffset, hour + 4),
    );
  }

  findAllCategories(): Promise<Category[]> {
    return this.categoryRepository.find();
  }

  async createCategory(data: CreateCategoryInput): Promise<Category> {
    const category: Category = Object.assign(new Category(), data);
    return this.categoryRepository.save(category);
  }

  findProductsByBusiness(businessId: string): Promise<Product[]> {
    return this.productRepository.find({
      where: { business: { id: businessId } },
      relations: { category: true },
    });
  }

  findProductById(id: string): Promise<Product | null> {
    return this.productRepository.findOne({
      where: { id },
      relations: { business: true, category: true },
    });
  }

  async createProduct(data: ProductWriteInput): Promise<Product> {
    const businessId = (data.businessId ?? data.business?.id ?? '').trim();
    if (!businessId) {
      throw new BadRequestException('businessId is required');
    }
    const business = await this.businessRepository.findOne({
      where: { id: businessId },
    });
    if (!business) {
      throw new BadRequestException('Negocio no encontrado.');
    }
    const name = String(data.name ?? '').trim();
    const description = String(data.description ?? '').trim();
    const imageUrl = String(data.imageUrl ?? '').trim();
    const categoryName = String(
      data.categoryName ?? data.category?.name ?? '',
    ).trim();
    const subcategoryName = String(data.subcategoryName ?? '').trim();
    const price = Number(data.price);
    if (
      !name ||
      !description ||
      !imageUrl ||
      !categoryName ||
      !subcategoryName ||
      !Number.isFinite(price) ||
      price <= 0
    ) {
      throw new BadRequestException(
        'El producto requiere nombre, descripcion, precio, imagen, categoria y subcategoria.',
      );
    }
    const product: Product = Object.assign(new Product(), {
      ...data,
      name,
      description,
      price,
      imageUrl,
      business,
      businessType: data.businessType ?? business.category ?? '',
      categoryName,
      subcategoryName,
      barcode: String(data.barcode ?? '').trim() || null,
      brand: String(data.brand ?? '').trim(),
      model: String(data.model ?? '').trim(),
      partNumber: String(data.partNumber ?? '').trim() || null,
      keywords: Array.isArray(data.keywords)
        ? data.keywords
            .map((value: unknown) => this.scalarString(value).trim())
            .filter(Boolean)
            .slice(0, 30)
        : [],
      stock:
        data.stock === null || data.stock === undefined || data.stock === ''
          ? null
          : Number(data.stock),
      isAvailable: data.isAvailable ?? true,
      isActive: data.isActive ?? true,
    });
    return this.productRepository.save(product);
  }

  async deleteProduct(id: string): Promise<{ deleted: boolean }> {
    const result = await this.productRepository.delete(id);
    return { deleted: (result.affected ?? 0) > 0 };
  }

  async updateProduct(
    id: string,
    data: ProductWriteInput,
  ): Promise<Product | null> {
    const allowed = [
      'name',
      'description',
      'price',
      'imageUrl',
      'businessType',
      'categoryName',
      'subcategoryName',
      'barcode',
      'brand',
      'model',
      'partNumber',
      'keywords',
      'stock',
      'isAvailable',
      'isActive',
    ];
    const rawPatch = this.pickRecordFields(data, allowed);
    if ('stock' in rawPatch) {
      rawPatch.stock =
        rawPatch.stock === null ||
        rawPatch.stock === undefined ||
        rawPatch.stock === ''
          ? null
          : Number(rawPatch.stock);
    }
    const patch: Partial<Product> = {};
    Object.assign(patch, rawPatch);
    await this.productRepository.update(id, patch);
    return this.findProductById(id);
  }

  private pickRecordFields(
    data: Record<string, unknown>,
    allowed: readonly string[],
  ): Record<string, unknown> {
    const patch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      if (allowed.includes(key)) patch[key] = value;
    }
    return patch;
  }

  private scalarString(value: unknown): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value;
    if (
      typeof value === 'number' ||
      typeof value === 'bigint' ||
      typeof value === 'boolean' ||
      typeof value === 'symbol'
    ) {
      return String(value);
    }
    return '';
  }

  private iconKeyFor(category: string): string {
    const value = this.normalize(category);

    if (value.includes('restaurant') || value.includes('comida')) {
      return 'restaurant';
    }

    if (value.includes('farmac')) {
      return 'pharmacy';
    }

    if (value.includes('pasteler') || value.includes('panader')) {
      return 'bakery';
    }

    if (value.includes('mercado') || value.includes('supermercado')) {
      return 'supermarket';
    }

    if (
      value.includes('tienda') ||
      value.includes('licorer') ||
      value.includes('ferreter')
    ) {
      return 'store';
    }

    return 'other';
  }

  private isMenuCategory(category: string): boolean {
    const value = this.normalize(category);

    return (
      value.includes('restaurant') ||
      value.includes('pasteler') ||
      value.includes('comida')
    );
  }

  private normalize(value = ''): string {
    return value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }

  async seed() {
    const categoriesData = [
      { name: 'Restaurantes', imageUrl: 'assets/categories/restaurantes.png' },
      { name: 'Pastelerías', imageUrl: 'assets/categories/pastelerias.png' },
      {
        name: 'Repuestos y herramientas',
        imageUrl: 'assets/categories/ferreterias.png',
      },
      { name: 'Farmacias', imageUrl: 'assets/categories/farmacias.png' },
      { name: 'Mercados', imageUrl: 'assets/categories/mercados.png' },
      { name: 'Mascotas', imageUrl: 'assets/categories/mascotas.png' },
      { name: 'Licorerías', imageUrl: 'assets/categories/licorerias.png' },
    ];

    const savedCategories: Category[] = [];

    for (const cat of categoriesData) {
      let category = await this.categoryRepository.findOneBy({
        name: cat.name,
      });

      if (!category) {
        category = Object.assign(new Category(), cat);
        await this.categoryRepository.save(category);
      }

      savedCategories.push(category);
    }

    const businessesData = [
      {
        name: 'Burger King',
        category: 'Restaurantes',
        description: 'Las mejores hamburguesas a la parrilla.',
        address: 'Av. Principal 123',
        zone: 'Norte',
        latitude: -17.7833,
        longitude: -63.1821,
        isOpen: true,
        imageUrl:
          'https://images.unsplash.com/photo-1571091718767-18b5b1457add?w=500&q=80',
        rating: 4.5,
      },
      {
        name: 'Farmacorp',
        category: 'Farmacias',
        description: 'Salud y bienestar a tu alcance.',
        address: 'Calle 7 Este',
        zone: 'Centro',
        latitude: -17.784,
        longitude: -63.181,
        isOpen: true,
        imageUrl:
          'https://images.unsplash.com/photo-1586015555751-63bb77f4322a?w=500&q=80',
        rating: 4.8,
      },
      {
        name: 'Supermercado Fidalga',
        category: 'Mercados',
        description: 'Todo lo que necesitas para tu hogar.',
        address: 'Anillo 2 y Av. Banzer',
        zone: 'Equipetrol',
        latitude: -17.775,
        longitude: -63.19,
        isOpen: true,
        imageUrl:
          'https://images.unsplash.com/photo-1542838132-92c53300491e?w=500&q=80',
        rating: 4.2,
      },
    ];

    const savedBusinesses: Business[] = [];

    for (const biz of businessesData) {
      let business = await this.businessRepository.findOneBy({
        name: biz.name,
      });

      if (!business) {
        business = Object.assign(new Business(), {
          ...biz,
          paymentStatus: BusinessPaymentStatus.PAID,
          ownerUserIds: [],
          acceptsRequests: true,
          usesMenuOverride: this.isMenuCategory(biz.category),
          isActive: true,
          isApproved: true,
          iconKey: this.iconKeyFor(biz.category),
          mainImagePath: '',
          referenceImagePath: '',
          deliveryTime: '30-45 min',
          preparationTime: '25 min',
        });

        await this.businessRepository.save(business);
      } else if (business.paymentStatus !== BusinessPaymentStatus.PAID) {
        business.paymentStatus = BusinessPaymentStatus.PAID;
        await this.businessRepository.save(business);
      }

      savedBusinesses.push(business);
    }

    const productsData = [
      {
        name: 'Whopper Clásica',
        description:
          'Hamburguesa con carne a la parrilla, tomate, lechuga y mayonesa.',
        price: 45,
        business: savedBusinesses[0],
        category: savedCategories[0],
      },
      {
        name: 'Papas Fritas Grandes',
        description: 'Porción grande de papas fritas crocantes.',
        price: 15,
        business: savedBusinesses[0],
        category: savedCategories[0],
      },
      {
        name: 'Paracetamol 500mg',
        description: 'Caja de 10 tabletas.',
        price: 10,
        business: savedBusinesses[1],
        category: savedCategories[2],
      },
      {
        name: 'Leche Pil 1L',
        description: 'Leche entera natural.',
        price: 6,
        business: savedBusinesses[2],
        category: savedCategories[1],
      },
    ];

    for (const prod of productsData) {
      const existingProduct = await this.productRepository.findOne({
        where: {
          name: prod.name,
          business: { id: prod.business.id },
        },
      });

      if (!existingProduct) {
        const product: Product = Object.assign(new Product(), prod);
        await this.productRepository.save(product);
      }
    }

    return { message: 'Database seeded successfully!' };
  }
}
