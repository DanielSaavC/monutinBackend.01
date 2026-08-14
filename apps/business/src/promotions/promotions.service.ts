import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import {
  Promotion,
  PromotionBranch,
  PromotionCondition,
  PromotionDiscountMethod,
  PromotionProduct,
  PromotionProductRole,
  PromotionScope,
  PromotionStatus,
  PromotionType,
  PromotionUsage,
  PromotionUsageStatus,
} from './entities/promotion.entity';

export type Actor = {
  actorId: string;
  businessIds: string[];
  isAdmin?: boolean;
};

type ProductInput = {
  productId: string;
  quantity?: number;
  role?: PromotionProductRole | string;
};

type ConditionInput = {
  key?: string;
  conditionKey?: string;
  operator?: string;
  value: unknown;
};

@Injectable()
export class PromotionsService {
  private readonly uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  private readonly timezone =
    process.env.PROMOTION_TIMEZONE || 'America/La_Paz';

  constructor(
    @InjectRepository(Promotion)
    private readonly promotions: Repository<Promotion>,
    @InjectRepository(PromotionProduct)
    private readonly products: Repository<PromotionProduct>,
    @InjectRepository(PromotionBranch)
    private readonly branches: Repository<PromotionBranch>,
    @InjectRepository(PromotionCondition)
    private readonly conditions: Repository<PromotionCondition>,
    @InjectRepository(PromotionUsage)
    private readonly usages: Repository<PromotionUsage>,
  ) {}

  async publicList(query: Record<string, unknown>) {
    await this.refreshTimeStatuses();
    const page = this.page(query.page);
    const limit = this.limit(query.limit);
    const type = this.optionalEnum(query.type, PromotionType, 'tipo');
    const schedule = this.publicScheduleFilter(new Date());
    const qb = this.promotions
      .createQueryBuilder('promotion')
      .innerJoinAndSelect('promotion.business', 'business')
      .leftJoinAndSelect('promotion.products', 'product')
      .leftJoinAndSelect('promotion.branches', 'branch')
      .leftJoinAndSelect('promotion.conditions', 'condition')
      .where('promotion.status = :active', {
        active: PromotionStatus.ACTIVE,
      })
      .andWhere('promotion."startsAt" <= NOW()')
      .andWhere('promotion."endsAt" > NOW()')
      .andWhere('(promotion.stock IS NULL OR promotion.stock > 0)')
      .andWhere(schedule.sql, schedule.parameters)
      .andWhere(
        `(
        promotion."useLimit" IS NULL OR
        promotion."useLimit" > COALESCE((
          SELECT SUM(public_usage.quantity)
          FROM promotion_usages public_usage
          WHERE public_usage."promotionId" = promotion.id
            AND public_usage.status IN ('reserved', 'redeemed')
        ), 0)
      )`,
      )
      .andWhere('business."isActive" = true')
      .andWhere('business."isApproved" = true');

    if (type) qb.andWhere('promotion.type = :type', { type });
    const businessTypeCode = this.optionalText(query.businessTypeCode, 60);
    if (businessTypeCode) {
      qb.andWhere('business."businessTypeCode" = :businessTypeCode', {
        businessTypeCode,
      });
    }
    const businessId = this.optionalUuid(query.businessId, 'businessId');
    if (businessId)
      qb.andWhere('promotion."businessId" = :businessId', { businessId });
    const branchId = this.optionalUuid(query.branchId, 'branchId');
    if (branchId) qb.andWhere('branch."branchId" = :branchId', { branchId });
    const categoryId = this.optionalUuid(query.categoryId, 'categoryId');
    if (categoryId) {
      qb.andWhere(
        `EXISTS (
          SELECT 1
          FROM promotion_products category_product
          LEFT JOIN business_inventory_items inventory
            ON inventory.id = category_product."productId"
          LEFT JOIN global_products global_product
            ON global_product.id = inventory."globalProductId"
          LEFT JOIN products legacy_product
            ON legacy_product.id = category_product."productId"
          WHERE category_product."promotionId" = promotion.id
            AND COALESCE(global_product."categoryId", legacy_product."categoryId"::text) = :categoryId
        )`,
        { categoryId },
      );
    }

    qb.orderBy('promotion.isFeatured', 'DESC')
      .addOrderBy('promotion.popularityScore', 'DESC')
      .addOrderBy('promotion.endsAt', 'ASC')
      .skip((page - 1) * limit)
      .take(limit);
    const [rows, total] = await qb.getManyAndCount();
    const latitude = this.optionalCoordinate(
      query.latitude,
      -90,
      90,
      'latitude',
    );
    const longitude = this.optionalCoordinate(
      query.longitude,
      -180,
      180,
      'longitude',
    );
    const usageCounts = await this.usageCounts(
      rows.map((promotion) => promotion.id),
    );
    const items = rows.map((promotion) =>
      this.view(
        promotion,
        latitude,
        longitude,
        usageCounts.get(promotion.id) ?? 0,
      ),
    );
    const response: Record<string, unknown> = { items, page, limit, total };
    if (this.scalarText(query.groupBy) === 'business_type') {
      const groups = new Map<
        string,
        { key: string; name: string; items: Array<(typeof items)[number]> }
      >();
      for (const item of items) {
        const key = item.business?.businessTypeCode || 'OTHER';
        const group = groups.get(key) ?? {
          key,
          name: item.business?.category || 'Otros',
          items: [],
        };
        group.items.push(item);
        groups.set(key, group);
      }
      response.groups = [...groups.values()];
    }
    return response;
  }

  private publicScheduleFilter(now: Date) {
    const clock = this.localScheduleClock(now);
    return {
      sql: `(
        (
          promotion."dailyStartTime" IS NULL
          AND promotion."dailyEndTime" IS NULL
          AND promotion."daysOfWeek" @> CAST(:scheduleCurrentDay AS jsonb)
        )
        OR (
          promotion."dailyStartTime" IS NOT NULL
          AND promotion."dailyEndTime" IS NOT NULL
          AND promotion."dailyStartTime" < promotion."dailyEndTime"
          AND promotion."daysOfWeek" @> CAST(:scheduleCurrentDay AS jsonb)
          AND CAST(:scheduleLocalTime AS time) >= promotion."dailyStartTime"
          AND CAST(:scheduleLocalTime AS time) < promotion."dailyEndTime"
        )
        OR (
          promotion."dailyStartTime" IS NOT NULL
          AND promotion."dailyEndTime" IS NOT NULL
          AND promotion."dailyStartTime" > promotion."dailyEndTime"
          AND (
            (
              CAST(:scheduleLocalTime AS time) >= promotion."dailyStartTime"
              AND promotion."daysOfWeek" @> CAST(:scheduleCurrentDay AS jsonb)
            )
            OR (
              CAST(:scheduleLocalTime AS time) < promotion."dailyEndTime"
              AND promotion."daysOfWeek" @> CAST(:schedulePreviousDay AS jsonb)
            )
          )
        )
      )`,
      parameters: {
        scheduleCurrentDay: JSON.stringify([clock.weekday]),
        schedulePreviousDay: JSON.stringify([(clock.weekday + 6) % 7]),
        scheduleLocalTime: clock.time,
      },
    };
  }

  private localScheduleClock(now: Date) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: this.timezone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const values = Object.fromEntries(
      parts.map((part) => [part.type, part.value]),
    );
    const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(
      values.weekday,
    );
    if (weekday < 0 || !values.hour || !values.minute || !values.second) {
      throw new Error('No se pudo calcular el horario local de promociones.');
    }
    return {
      weekday,
      time: `${values.hour}:${values.minute}:${values.second}`,
    };
  }

  async publicDetail(id: string, query: Record<string, unknown> = {}) {
    await this.refreshTimeStatuses();
    const promotion = await this.promotions.findOne({
      where: { id },
      relations: {
        business: true,
        products: true,
        branches: true,
        conditions: true,
      },
    });
    const usageCount = promotion
      ? ((await this.usageCounts([promotion.id])).get(promotion.id) ?? 0)
      : 0;
    if (!this.isPubliclyActive(promotion, usageCount)) {
      throw new NotFoundException('Promoción no encontrada.');
    }
    const latitude = this.optionalCoordinate(
      query.latitude,
      -90,
      90,
      'latitude',
    );
    const longitude = this.optionalCoordinate(
      query.longitude,
      -180,
      180,
      'longitude',
    );
    return this.view(promotion!, latitude, longitude, usageCount);
  }

  async partnerList(actor: Actor, query: Record<string, unknown>) {
    await this.refreshTimeStatuses();
    const page = this.page(query.page);
    const limit = this.limit(query.limit);
    const allowed = this.actorBusinessIds(actor);
    const requestedBusinessId = this.optionalUuid(
      query.businessId,
      'businessId',
    );
    if (requestedBusinessId)
      this.assertActorBusiness(actor, requestedBusinessId);
    const status = this.optionalEnum(query.status, PromotionStatus, 'estado');
    const type = this.optionalEnum(query.type, PromotionType, 'tipo');
    const qb = this.promotions
      .createQueryBuilder('promotion')
      .innerJoinAndSelect('promotion.business', 'business')
      .leftJoinAndSelect('promotion.products', 'product')
      .leftJoinAndSelect('promotion.branches', 'branch')
      .leftJoinAndSelect('promotion.conditions', 'condition');
    if (!actor.isAdmin || requestedBusinessId) {
      qb.where('promotion."businessId" IN (:...businessIds)', {
        businessIds: requestedBusinessId ? [requestedBusinessId] : allowed,
      });
    }
    if (status) qb.andWhere('promotion.status = :status', { status });
    if (type) qb.andWhere('promotion.type = :type', { type });
    qb.orderBy('promotion.updatedAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);
    const [rows, total] = await qb.getManyAndCount();
    return {
      items: rows.map((promotion) => this.view(promotion)),
      page,
      limit,
      total,
    };
  }

  async partnerDetail(actor: Actor, id: string) {
    const promotion = await this.findOwned(actor, id);
    return this.view(promotion);
  }

  async create(actor: Actor, input: Record<string, unknown>) {
    const businessId = this.requiredUuid(input.businessId, 'businessId');
    this.assertActorBusiness(actor, businessId);
    return this.promotions.manager.transaction(async (manager) => {
      await this.assertBusinessesCanPublish(
        manager,
        actor,
        businessId,
        input.branchIds,
      );
      const normalized = await this.normalize(manager, input, null, actor);
      const promotion = manager
        .getRepository(Promotion)
        .create(normalized.promotion);
      const saved = await manager.getRepository(Promotion).save(promotion);
      await this.replaceRelations(manager, saved, normalized);
      return this.view(await this.findOneWithRelations(manager, saved.id));
    });
  }

  async update(actor: Actor, id: string, patch: Record<string, unknown>) {
    return this.promotions.manager.transaction(async (manager) => {
      const current = await this.findOwned(actor, id, manager, true);
      if (
        [PromotionStatus.EXPIRED, PromotionStatus.ENDED].includes(
          current.status,
        )
      ) {
        throw new ConflictException(
          'Una promoción finalizada debe duplicarse para volver a utilizarse.',
        );
      }
      if (
        patch.businessId &&
        this.scalarText(patch.businessId) !== current.businessId
      ) {
        throw new BadRequestException('No se puede transferir una promoción.');
      }
      await this.assertBusinessesCanPublish(
        manager,
        actor,
        current.businessId,
        patch.branchIds ?? current.branches.map((branch) => branch.branchId),
      );
      const normalized = await this.normalize(
        manager,
        {
          ...this.editableSnapshot(current),
          ...patch,
          businessId: current.businessId,
        },
        current,
        actor,
      );
      Object.assign(current, normalized.promotion, { id: current.id });
      await manager.getRepository(Promotion).save(current);
      await this.replaceRelations(manager, current, normalized);
      return this.view(await this.findOneWithRelations(manager, current.id));
    });
  }

  async validateDraft(actor: Actor, input: Record<string, unknown>) {
    const draft = this.isRecord(input.promotion) ? input.promotion : input;
    const businessId = this.requiredUuid(draft.businessId, 'businessId');
    this.assertActorBusiness(actor, businessId);
    return this.promotions.manager.transaction(async (manager) => {
      await this.assertBusinessesCanPublish(
        manager,
        actor,
        businessId,
        draft.branchIds,
      );
      const normalized = await this.normalize(manager, draft, null, actor);
      return {
        valid: true,
        normalized: {
          ...normalized.promotion,
          branchIds: normalized.branchIds,
          products: normalized.products.map((product) => ({
            productId: product.productId,
            quantity: product.quantity,
            role: product.role,
            unitPrice: product.unitPriceSnapshot,
          })),
          conditions: normalized.conditions.map((condition) => ({
            key: condition.conditionKey,
            operator: condition.operator,
            value: condition.value,
          })),
        },
      };
    });
  }

  async pause(actor: Actor, id: string) {
    const promotion = await this.findOwned(actor, id);
    if (
      [PromotionStatus.ENDED, PromotionStatus.EXPIRED].includes(
        promotion.status,
      )
    ) {
      throw new ConflictException('La promoción ya finalizó.');
    }
    promotion.status = PromotionStatus.PAUSED;
    await this.promotions.save(promotion);
    return this.partnerDetail(actor, id);
  }

  async activate(actor: Actor, id: string) {
    const promotion = await this.findOwned(actor, id);
    await this.assertBusinessesCanPublish(
      this.promotions.manager,
      actor,
      promotion.businessId,
      promotion.branches.map((branch) => branch.branchId),
    );
    const now = Date.now();
    if (promotion.endsAt.getTime() <= now) {
      throw new ConflictException('La vigencia de la promoción ya terminó.');
    }
    if (promotion.stock === 0) {
      throw new ConflictException('La promoción no tiene stock.');
    }
    promotion.status =
      promotion.startsAt.getTime() > now
        ? PromotionStatus.SCHEDULED
        : PromotionStatus.ACTIVE;
    await this.promotions.save(promotion);
    return this.partnerDetail(actor, id);
  }

  async end(actor: Actor, id: string) {
    const promotion = await this.findOwned(actor, id);
    promotion.status = PromotionStatus.ENDED;
    promotion.endsAt = new Date(
      Math.min(Date.now(), promotion.endsAt.getTime()),
    );
    await this.promotions.save(promotion);
    return this.partnerDetail(actor, id);
  }

  async duplicate(
    actor: Actor,
    id: string,
    patch: Record<string, unknown> = {},
  ) {
    const source = await this.findOwned(actor, id);
    const duration = Math.max(
      60_000,
      source.endsAt.getTime() - source.startsAt.getTime(),
    );
    const startsAt = patch.startsAt
      ? this.date(patch.startsAt, 'startsAt')
      : new Date();
    const endsAt = patch.endsAt
      ? this.date(patch.endsAt, 'endsAt')
      : new Date(startsAt.getTime() + duration);
    return this.create(actor, {
      ...this.editableSnapshot(source),
      ...patch,
      id: undefined,
      name: patch.name ?? `${source.name} (copia)`,
      status: PromotionStatus.DRAFT,
      startsAt,
      endsAt,
      businessId: source.businessId,
    });
  }

  async stats(actor: Actor, id: string) {
    const promotion = await this.findOwned(actor, id);
    const rows = await this.usages
      .createQueryBuilder('usage')
      .select('COUNT(*)', 'usageCount')
      .addSelect('COUNT(DISTINCT usage.userId)', 'customerCount')
      .addSelect('COALESCE(SUM(usage.quantity), 0)', 'quantity')
      .addSelect('COALESCE(SUM(usage.productDiscount), 0)', 'productDiscount')
      .addSelect('COALESCE(SUM(usage.deliveryDiscount), 0)', 'deliveryDiscount')
      .addSelect('COALESCE(SUM(usage.orderSubtotal), 0)', 'attributedSales')
      .where('usage.promotionId = :id', { id })
      .andWhere('usage.status = :status', {
        status: PromotionUsageStatus.REDEEMED,
      })
      .getRawOne<Record<string, string>>();
    const usageCount = Number(rows?.usageCount ?? 0);
    if (usageCount > 0 && promotion.popularitySource !== 'featured') {
      promotion.popularityScore = usageCount;
      promotion.popularitySource = 'metrics';
      await this.promotions.save(promotion);
    }
    return {
      promotionId: id,
      views: 0,
      uses: usageCount,
      usageCount,
      customerCount: Number(rows?.customerCount ?? 0),
      quantity: Number(rows?.quantity ?? 0),
      productDiscount: Number(rows?.productDiscount ?? 0),
      deliveryDiscount: Number(rows?.deliveryDiscount ?? 0),
      totalBenefit:
        Number(rows?.productDiscount ?? 0) +
        Number(rows?.deliveryDiscount ?? 0),
      attributedSales: Number(rows?.attributedSales ?? 0),
      revenue: Number(rows?.attributedSales ?? 0),
      salesTotal: Number(rows?.attributedSales ?? 0),
      savingsGranted:
        Number(rows?.productDiscount ?? 0) +
        Number(rows?.deliveryDiscount ?? 0),
      discountTotal:
        Number(rows?.productDiscount ?? 0) +
        Number(rows?.deliveryDiscount ?? 0),
      popularityScore: usageCount > 0 ? usageCount : promotion.popularityScore,
      popularitySource: usageCount > 0 ? 'metrics' : promotion.popularitySource,
    };
  }

  private async normalize(
    manager: EntityManager,
    input: Record<string, unknown>,
    current: Promotion | null,
    actor: Actor,
  ) {
    const businessId = this.requiredUuid(
      input.businessId ?? current?.businessId,
      'businessId',
    );
    const type = this.requiredEnum(
      input.type ?? current?.type,
      PromotionType,
      'tipo',
    );
    let scope = this.requiredEnum(
      input.scope ?? current?.scope,
      PromotionScope,
      'alcance',
    );
    if (type === PromotionType.POPULAR_COMBO) scope = PromotionScope.COMBO;
    const name = this.requiredText(input.name ?? current?.name, 180, 'nombre');
    const startsAt = this.date(input.startsAt ?? current?.startsAt, 'startsAt');
    const endsAt = this.date(input.endsAt ?? current?.endsAt, 'endsAt');
    if (endsAt <= startsAt) {
      throw new BadRequestException('endsAt debe ser posterior a startsAt.');
    }
    if (
      type === PromotionType.DAILY_DEAL &&
      endsAt.getTime() - startsAt.getTime() > 24 * 60 * 60 * 1000
    ) {
      throw new BadRequestException(
        'Una oferta del día no puede durar más de 24 horas.',
      );
    }
    const daysOfWeek = this.days(input.daysOfWeek ?? current?.daysOfWeek);
    const dailyStartTime = this.time(
      input.dailyStartTime ?? current?.dailyStartTime,
    );
    const dailyEndTime = this.time(input.dailyEndTime ?? current?.dailyEndTime);
    this.assertDailyWindow(dailyStartTime, dailyEndTime);
    const requestedStatus = this.requiredEnum(
      input.status ?? current?.status ?? PromotionStatus.DRAFT,
      PromotionStatus,
      'estado',
    );
    let status = requestedStatus;
    if (endsAt.getTime() <= Date.now()) status = PromotionStatus.EXPIRED;
    else if (
      [PromotionStatus.ACTIVE, PromotionStatus.SCHEDULED].includes(status) &&
      startsAt.getTime() > Date.now()
    )
      status = PromotionStatus.SCHEDULED;
    else if (
      status === PromotionStatus.SCHEDULED &&
      startsAt.getTime() <= Date.now()
    ) {
      status = PromotionStatus.ACTIVE;
    }
    const branchIds = this.branchIds(input.branchIds, businessId);
    const productInput: ProductInput[] = Array.isArray(input.products)
      ? input.products.map((product) => this.productInput(product))
      : (current?.products.map((product) => ({
          productId: product.productId,
          quantity: product.quantity,
          role: product.role,
        })) ?? []);
    const products = await this.resolveProducts(
      manager,
      productInput,
      branchIds,
      type,
    );
    if (
      [PromotionScope.PRODUCT, PromotionScope.COMBO].includes(scope) &&
      products.length === 0
    ) {
      throw new BadRequestException('La promoción requiere productos.');
    }
    if (type === PromotionType.POPULAR_COMBO && products.length < 2) {
      throw new BadRequestException(
        'Un combo debe contener al menos dos productos.',
      );
    }
    const originalPrice = products.length
      ? this.money(
          products.reduce(
            (sum, product) =>
              sum + product.unitPriceSnapshot * product.quantity,
            0,
          ),
        )
      : this.optionalMoney(input.originalPrice ?? current?.originalPrice);
    const rawDiscountMethod =
      input.discountMethod === 'fixed_amount'
        ? PromotionDiscountMethod.FIXED
        : (input.discountMethod ?? current?.discountMethod);
    const discountMethod =
      type === PromotionType.FREE_DELIVERY
        ? null
        : type === PromotionType.POPULAR_COMBO &&
            (input.promotionalPrice ?? current?.promotionalPrice) != null
          ? PromotionDiscountMethod.FIXED_PRICE
          : this.optionalEnum(
              rawDiscountMethod,
              PromotionDiscountMethod,
              'método de descuento',
            );
    const promotionalPrice = this.optionalMoney(
      input.promotionalPrice ?? current?.promotionalPrice,
    );
    const discountPercent =
      discountMethod === PromotionDiscountMethod.PERCENTAGE
        ? this.optionalNumber(
            input.discountPercent ?? current?.discountPercent,
            0.01,
            100,
            'discountPercent',
          )
        : null;
    const discountAmount =
      discountMethod === PromotionDiscountMethod.FIXED
        ? this.optionalMoney(input.discountAmount ?? current?.discountAmount)
        : null;
    if (type !== PromotionType.FREE_DELIVERY && !discountMethod) {
      throw new BadRequestException('Selecciona el método de descuento.');
    }
    if (
      discountMethod === PromotionDiscountMethod.PERCENTAGE &&
      !discountPercent
    ) {
      throw new BadRequestException(
        'El porcentaje de descuento es obligatorio.',
      );
    }
    if (discountMethod === PromotionDiscountMethod.FIXED && !discountAmount) {
      throw new BadRequestException('El monto de descuento es obligatorio.');
    }
    if (
      discountMethod === PromotionDiscountMethod.FIXED_PRICE &&
      (promotionalPrice == null || promotionalPrice < 0)
    ) {
      throw new BadRequestException('El precio promocional es obligatorio.');
    }
    if (
      promotionalPrice != null &&
      originalPrice != null &&
      promotionalPrice >= originalPrice
    ) {
      throw new BadRequestException(
        'El precio promocional debe generar ahorro.',
      );
    }
    const stock = this.optionalInteger(
      input.stock ?? current?.stock,
      0,
      'stock',
    );
    if (status === PromotionStatus.ACTIVE && stock === 0) {
      throw new BadRequestException(
        'No se puede activar una promoción sin stock.',
      );
    }
    const useLimit = this.optionalInteger(
      input.useLimit ?? current?.useLimit,
      1,
      'useLimit',
    );
    const perCustomerLimit = this.optionalInteger(
      input.perCustomerLimit ?? current?.perCustomerLimit,
      1,
      'perCustomerLimit',
    );
    if (
      useLimit != null &&
      perCustomerLimit != null &&
      perCustomerLimit > useLimit
    ) {
      throw new BadRequestException(
        'El límite por cliente excede el límite total.',
      );
    }
    const conditions: ConditionInput[] = Array.isArray(input.conditionRules)
      ? input.conditionRules.map((condition) => this.conditionInput(condition))
      : Array.isArray(input.conditions)
        ? input.conditions.map((condition) => this.conditionInput(condition))
        : (current?.conditions.map((condition) => ({
            key: condition.conditionKey,
            operator: condition.operator,
            value: condition.value,
          })) ?? []);
    const normalizedConditions = conditions.map((condition) =>
      this.normalizeCondition(condition),
    );
    if (
      scope === PromotionScope.CATEGORY &&
      !normalizedConditions.some(
        (condition) => condition.conditionKey === 'category_ids',
      )
    ) {
      throw new BadRequestException(
        'Una promoción por categoría requiere category_ids.',
      );
    }
    return {
      promotion: {
        businessId,
        type,
        status,
        scope,
        name,
        description:
          this.optionalText(input.description ?? current?.description, 4000) ??
          '',
        terms:
          typeof input.conditions === 'string'
            ? (this.optionalText(input.conditions, 4000) ?? '')
            : (this.optionalText(input.terms ?? current?.terms, 4000) ?? ''),
        imageUrl: this.optionalText(
          input.imageUrl ?? current?.imageUrl,
          6_000_000,
        ),
        originalPrice,
        promotionalPrice,
        discountMethod,
        discountPercent,
        discountAmount,
        minPurchase:
          this.optionalMoney(input.minPurchase ?? current?.minPurchase) ?? 0,
        maxDiscount: this.optionalMoney(
          input.maxDiscount ?? current?.maxDiscount,
        ),
        stock,
        useLimit,
        perCustomerLimit,
        deliveryRadiusKm: this.optionalNumber(
          input.deliveryRadiusKm ?? current?.deliveryRadiusKm,
          0.01,
          1000,
          'deliveryRadiusKm',
        ),
        deliveryZones: this.textArray(
          input.deliveryZones ?? current?.deliveryZones,
          100,
          180,
        ),
        daysOfWeek,
        dailyStartTime,
        dailyEndTime,
        startsAt,
        endsAt,
        isStackable: Boolean(
          input.isStackable ?? current?.isStackable ?? false,
        ),
        allowWithFreeDelivery: Boolean(
          input.allowWithFreeDelivery ??
          current?.allowWithFreeDelivery ??
          false,
        ),
        autoApply: Boolean(input.autoApply ?? current?.autoApply ?? true),
        isFeatured: Boolean(input.isFeatured ?? current?.isFeatured ?? false),
        popularityScore: Number(current?.popularityScore ?? 0),
        popularitySource: input.isFeatured
          ? 'featured'
          : (current?.popularitySource ?? 'created'),
        createdByUserId: current?.createdByUserId ?? actor.actorId,
      } as Partial<Promotion>,
      branchIds,
      products,
      conditions: normalizedConditions,
    };
  }

  private async resolveProducts(
    manager: EntityManager,
    inputs: ProductInput[],
    businessIds: string[],
    type: PromotionType,
  ) {
    if (!inputs.length) return [];
    if (inputs.length > 100)
      throw new BadRequestException('Demasiados productos.');
    const normalized = inputs.map((input) => ({
      productId: this.requiredUuid(input.productId, 'productId'),
      quantity: this.number(input.quantity ?? 1, 0.01, 10_000, 'quantity'),
      role:
        type === PromotionType.POPULAR_COMBO
          ? PromotionProductRole.COMBO_ITEM
          : (this.optionalEnum(
              input.role === 'target'
                ? PromotionProductRole.ELIGIBLE
                : input.role,
              PromotionProductRole,
              'rol',
            ) ?? PromotionProductRole.ELIGIBLE),
    }));
    if (
      new Set(normalized.map((product) => product.productId)).size !==
      normalized.length
    ) {
      throw new BadRequestException('No repitas productos en la promoción.');
    }
    const ids = normalized.map((product) => product.productId);
    const rows: Array<{
      id: string;
      businessId: string;
      price: number;
      name: string;
      imageUrl: string | null;
    }> = await manager.query(
      `SELECT inventory.id::text AS id,
                inventory."businessId"::text AS "businessId",
                inventory.price::float8 AS price,
                COALESCE(NULLIF(product."commercialName", ''), product.name) AS name,
                COALESCE(inventory."businessImageUrl", product.images->>0) AS "imageUrl"
         FROM business_inventory_items inventory
         INNER JOIN global_products product
           ON product.id = inventory."globalProductId"
         WHERE inventory.id = ANY($1::uuid[])
           AND inventory."businessId" = ANY($2::uuid[])
           AND inventory."isActive" = true
           AND product."isActive" = true
         UNION ALL
         SELECT product.id::text AS id,
                product."businessId"::text AS "businessId",
                product.price::float8 AS price,
                product.name,
                product."imageUrl" AS "imageUrl"
         FROM products product
         WHERE product.id = ANY($1::uuid[])
           AND product."businessId" = ANY($2::uuid[])
           AND product."isActive" = true`,
      [ids, businessIds],
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    if (normalized.some((product) => !byId.has(product.productId))) {
      throw new ForbiddenException(
        'Solo puedes promocionar productos activos de tus propias sucursales.',
      );
    }
    return normalized.map((product) => ({
      ...product,
      unitPriceSnapshot: this.money(Number(byId.get(product.productId)!.price)),
      productNameSnapshot: String(byId.get(product.productId)!.name).slice(
        0,
        180,
      ),
      imageUrlSnapshot: byId.get(product.productId)!.imageUrl
        ? String(byId.get(product.productId)!.imageUrl)
        : null,
    }));
  }

  private async replaceRelations(
    manager: EntityManager,
    promotion: Promotion,
    normalized: {
      branchIds: string[];
      products: Array<{
        productId: string;
        quantity: number;
        role: PromotionProductRole;
        unitPriceSnapshot: number;
      }>;
      conditions: Array<{
        conditionKey: string;
        operator: string;
        value: unknown;
      }>;
    },
  ) {
    await manager
      .getRepository(PromotionProduct)
      .delete({ promotionId: promotion.id });
    await manager
      .getRepository(PromotionBranch)
      .delete({ promotionId: promotion.id });
    await manager
      .getRepository(PromotionCondition)
      .delete({ promotionId: promotion.id });
    if (normalized.products.length) {
      await manager.getRepository(PromotionProduct).save(
        normalized.products.map((product) =>
          manager.getRepository(PromotionProduct).create({
            ...product,
            promotionId: promotion.id,
          }),
        ),
      );
    }
    await manager.getRepository(PromotionBranch).save(
      normalized.branchIds.map((branchId) =>
        manager.getRepository(PromotionBranch).create({
          promotionId: promotion.id,
          branchId,
        }),
      ),
    );
    if (normalized.conditions.length) {
      await manager.getRepository(PromotionCondition).save(
        normalized.conditions.map((condition) =>
          manager.getRepository(PromotionCondition).create({
            ...condition,
            promotionId: promotion.id,
          }),
        ),
      );
    }
  }

  private async assertBusinessesCanPublish(
    manager: EntityManager,
    actor: Actor,
    businessId: string,
    requestedBranchIds?: unknown,
  ) {
    const branchIds = this.branchIds(requestedBranchIds, businessId);
    for (const branchId of branchIds) this.assertActorBusiness(actor, branchId);
    const rows: Array<{ id: string }> = await manager.query(
      `SELECT id::text AS id
       FROM businesses
       WHERE id = ANY($1::uuid[])
         AND "isActive" = true
         AND "isApproved" = true`,
      [branchIds],
    );
    if (rows.length !== branchIds.length) {
      throw new ForbiddenException(
        'Un negocio suspendido o no aprobado no puede publicar promociones.',
      );
    }
  }

  private async findOwned(
    actor: Actor,
    id: string,
    manager: EntityManager = this.promotions.manager,
    lock = false,
  ) {
    this.requiredUuid(id, 'id');
    const qb = manager
      .getRepository(Promotion)
      .createQueryBuilder('promotion')
      .innerJoinAndSelect('promotion.business', 'business')
      .leftJoinAndSelect('promotion.products', 'product')
      .leftJoinAndSelect('promotion.branches', 'branch')
      .leftJoinAndSelect('promotion.conditions', 'condition')
      .where('promotion.id = :id', { id });
    if (lock) qb.setLock('pessimistic_write');
    const promotion = await qb.getOne();
    if (!promotion) throw new NotFoundException('Promoción no encontrada.');
    this.assertActorBusiness(actor, promotion.businessId);
    return promotion;
  }

  private async findOneWithRelations(manager: EntityManager, id: string) {
    return manager.getRepository(Promotion).findOneOrFail({
      where: { id },
      relations: {
        business: true,
        products: true,
        branches: true,
        conditions: true,
      },
    });
  }

  private async refreshTimeStatuses() {
    await this.promotions
      .createQueryBuilder()
      .update(Promotion)
      .set({ status: PromotionStatus.EXPIRED })
      .where('status IN (:...statuses)', {
        statuses: [PromotionStatus.ACTIVE, PromotionStatus.SCHEDULED],
      })
      .andWhere('"endsAt" <= NOW()')
      .execute();
    await this.promotions
      .createQueryBuilder()
      .update(Promotion)
      .set({ status: PromotionStatus.ACTIVE })
      .where('status = :scheduled', { scheduled: PromotionStatus.SCHEDULED })
      .andWhere('"startsAt" <= NOW()')
      .andWhere('"endsAt" > NOW()')
      .andWhere('(stock IS NULL OR stock > 0)')
      .execute();
  }

  private isPubliclyActive(
    promotion: Promotion | null,
    usageCount = 0,
    now = new Date(),
  ): boolean {
    if (!promotion?.business?.isActive || !promotion.business.isApproved)
      return false;
    const timestamp = now.getTime();
    return (
      promotion.status === PromotionStatus.ACTIVE &&
      promotion.startsAt.getTime() <= timestamp &&
      promotion.endsAt.getTime() > timestamp &&
      promotion.stock !== 0 &&
      (promotion.useLimit == null || usageCount < promotion.useLimit) &&
      this.isScheduleActive(promotion, now)
    );
  }

  private isScheduleActive(
    promotion: Pick<
      Promotion,
      'daysOfWeek' | 'dailyStartTime' | 'dailyEndTime'
    >,
    now: Date,
  ) {
    const clock = this.localScheduleClock(now);
    const days = Array.isArray(promotion.daysOfWeek)
      ? promotion.daysOfWeek.map(Number)
      : [0, 1, 2, 3, 4, 5, 6];
    if (!promotion.dailyStartTime || !promotion.dailyEndTime) {
      return days.includes(clock.weekday);
    }
    const start = promotion.dailyStartTime;
    const end = promotion.dailyEndTime;
    if (start < end) {
      return (
        days.includes(clock.weekday) && clock.time >= start && clock.time < end
      );
    }
    if (start > end) {
      if (clock.time >= start) return days.includes(clock.weekday);
      if (clock.time < end) return days.includes((clock.weekday + 6) % 7);
    }
    return false;
  }

  private view(
    promotion: Promotion,
    latitude?: number,
    longitude?: number,
    usageCount = 0,
  ) {
    const distanceKm =
      latitude == null || longitude == null
        ? null
        : this.distanceKm(
            latitude,
            longitude,
            Number(promotion.business?.latitude),
            Number(promotion.business?.longitude),
          );
    return {
      id: promotion.id,
      businessId: promotion.businessId,
      branchIds: (promotion.branches ?? []).map((branch) => branch.branchId),
      type: promotion.type,
      status: promotion.status,
      name: promotion.name,
      description: promotion.description,
      terms: promotion.terms,
      imageUrl: promotion.imageUrl,
      scope: promotion.scope,
      discountMethod: promotion.discountMethod,
      originalPrice: promotion.originalPrice,
      promotionalPrice: promotion.promotionalPrice,
      discountPercent: promotion.discountPercent,
      discountAmount: promotion.discountAmount,
      savings:
        promotion.originalPrice != null && promotion.promotionalPrice != null
          ? this.money(promotion.originalPrice - promotion.promotionalPrice)
          : promotion.discountAmount,
      minPurchase: promotion.minPurchase,
      maxDiscount: promotion.maxDiscount,
      stock: promotion.stock,
      useLimit: promotion.useLimit,
      usageCount,
      perCustomerLimit: promotion.perCustomerLimit,
      deliveryRadiusKm: promotion.deliveryRadiusKm,
      deliveryZones: promotion.deliveryZones,
      daysOfWeek: promotion.daysOfWeek,
      dailyStartTime: promotion.dailyStartTime,
      dailyEndTime: promotion.dailyEndTime,
      startsAt: promotion.startsAt,
      endsAt: promotion.endsAt,
      isStackable: promotion.isStackable,
      allowWithFreeDelivery: promotion.allowWithFreeDelivery,
      autoApply: promotion.autoApply,
      isFeatured: promotion.isFeatured,
      popularityScore: promotion.popularityScore,
      popularitySource: promotion.popularitySource,
      isActuallyPopular:
        promotion.popularitySource === 'metrics' &&
        promotion.popularityScore > 0,
      products: (promotion.products ?? []).map((product) => ({
        productId: product.productId,
        productName: product.productNameSnapshot,
        name: product.productNameSnapshot,
        quantity: product.quantity,
        role: product.role,
        unitPrice: product.unitPriceSnapshot,
        imageUrl: product.imageUrlSnapshot,
      })),
      conditions: promotion.terms,
      conditionRules: (promotion.conditions ?? []).map((condition) => ({
        key: condition.conditionKey,
        operator: condition.operator,
        value: condition.value,
      })),
      business: promotion.business
        ? {
            id: promotion.business.id,
            name: promotion.business.name,
            category: promotion.business.category,
            businessTypeCode: promotion.business.businessTypeCode,
            imageUrl: promotion.business.imageUrl,
            isOpen: promotion.business.isOpen,
            isActive: promotion.business.isActive,
            latitude: promotion.business.latitude,
            longitude: promotion.business.longitude,
          }
        : null,
      distanceKm,
      version: promotion.version,
      createdAt: promotion.createdAt,
      updatedAt: promotion.updatedAt,
    };
  }

  private editableSnapshot(promotion: Promotion) {
    return {
      businessId: promotion.businessId,
      type: promotion.type,
      status: promotion.status,
      name: promotion.name,
      description: promotion.description,
      terms: promotion.terms,
      imageUrl: promotion.imageUrl,
      scope: promotion.scope,
      discountMethod: promotion.discountMethod,
      promotionalPrice: promotion.promotionalPrice,
      discountPercent: promotion.discountPercent,
      discountAmount: promotion.discountAmount,
      minPurchase: promotion.minPurchase,
      maxDiscount: promotion.maxDiscount,
      stock: promotion.stock,
      useLimit: promotion.useLimit,
      perCustomerLimit: promotion.perCustomerLimit,
      deliveryRadiusKm: promotion.deliveryRadiusKm,
      deliveryZones: promotion.deliveryZones,
      daysOfWeek: promotion.daysOfWeek,
      dailyStartTime: promotion.dailyStartTime,
      dailyEndTime: promotion.dailyEndTime,
      startsAt: promotion.startsAt,
      endsAt: promotion.endsAt,
      isStackable: promotion.isStackable,
      allowWithFreeDelivery: promotion.allowWithFreeDelivery,
      autoApply: promotion.autoApply,
      isFeatured: promotion.isFeatured,
      branchIds: promotion.branches.map((branch) => branch.branchId),
      products: promotion.products.map((product) => ({
        productId: product.productId,
        quantity: product.quantity,
        role: product.role,
      })),
      conditions: promotion.conditions.map((condition) => ({
        key: condition.conditionKey,
        operator: condition.operator,
        value: condition.value,
      })),
    };
  }

  private async usageCounts(ids: string[]) {
    if (!ids.length) return new Map<string, number>();
    const rows = await this.usages
      .createQueryBuilder('usage')
      .select('usage.promotionId', 'promotionId')
      .addSelect('COALESCE(SUM(usage.quantity), 0)', 'quantity')
      .where('usage.promotionId IN (:...ids)', { ids })
      .andWhere('usage.status IN (:...statuses)', {
        statuses: [
          PromotionUsageStatus.RESERVED,
          PromotionUsageStatus.REDEEMED,
        ],
      })
      .groupBy('usage.promotionId')
      .getRawMany<Record<string, string>>();
    return new Map(
      rows.map((row) => [String(row.promotionId), Number(row.quantity ?? 0)]),
    );
  }

  private assertActorBusiness(actor: Actor, businessId: string) {
    if (actor.isAdmin) return;
    if (!this.actorBusinessIds(actor).includes(businessId)) {
      throw new ForbiddenException(
        'No puedes administrar promociones de otro negocio.',
      );
    }
  }

  private actorBusinessIds(actor: Actor) {
    const ids = [
      ...new Set((actor.businessIds ?? []).filter(Boolean).map(String)),
    ];
    if (!actor.isAdmin && ids.length === 0) {
      throw new ForbiddenException('No tienes un negocio asignado.');
    }
    return ids;
  }

  private branchIds(value: unknown, businessId: string) {
    const ids =
      Array.isArray(value) && value.length
        ? value.map((item) => this.requiredUuid(item, 'branchId'))
        : [businessId];
    return [...new Set(ids)];
  }

  private requiredUuid(value: unknown, field: string) {
    const text = this.scalarText(value);
    if (!this.uuid.test(text))
      throw new BadRequestException(`${field} no es válido.`);
    return text;
  }

  private optionalUuid(value: unknown, field: string) {
    if (this.scalarText(value) === '') return undefined;
    return this.requiredUuid(value, field);
  }

  private requiredText(value: unknown, max: number, field: string) {
    const text = this.scalarText(value);
    if (!text || text.length > max) {
      throw new BadRequestException(`${field} no es válido.`);
    }
    return text;
  }

  private optionalText(value: unknown, max: number) {
    const text = this.scalarText(value);
    if (text === '') return null;
    if (text.length > max)
      throw new BadRequestException('Texto demasiado largo.');
    return text;
  }

  private requiredEnum<T extends Record<string, string>>(
    value: unknown,
    values: T,
    field: string,
  ): T[keyof T] {
    const parsed = this.optionalEnum(value, values, field);
    if (!parsed) throw new BadRequestException(`El ${field} es obligatorio.`);
    return parsed;
  }

  private optionalEnum<T extends Record<string, string>>(
    value: unknown,
    values: T,
    field: string,
  ): T[keyof T] | undefined {
    const rawText = this.scalarText(value);
    if (rawText === '') return undefined;
    const text = rawText as T[keyof T];
    if (!Object.values(values).includes(text)) {
      throw new BadRequestException(`El ${field} no es válido.`);
    }
    return text;
  }

  private date(value: unknown, field: string) {
    const date =
      value instanceof Date ? value : new Date(this.scalarText(value));
    if (!Number.isFinite(date.getTime())) {
      throw new BadRequestException(`${field} no es una fecha válida.`);
    }
    return date;
  }

  private time(value: unknown): string | null {
    const text = this.scalarText(value);
    if (text === '') return null;
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(text)) {
      throw new BadRequestException('El horario diario no es válido.');
    }
    return text.length === 5 ? `${text}:00` : text;
  }

  private assertDailyWindow(start: string | null, end: string | null): void {
    if ((start === null) !== (end === null)) {
      throw new BadRequestException(
        'El horario diario requiere hora de inicio y fin.',
      );
    }
    if (start !== null && start === end) {
      throw new BadRequestException(
        'La hora de inicio y fin no pueden ser iguales.',
      );
    }
  }

  private days(value: unknown) {
    const source = value == null ? [0, 1, 2, 3, 4, 5, 6] : value;
    if (!Array.isArray(source) || source.length === 0) {
      throw new BadRequestException('Selecciona al menos un día de vigencia.');
    }
    const days = [...new Set(source.map(Number))];
    if (days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) {
      throw new BadRequestException('Los días de la semana no son válidos.');
    }
    return days.sort();
  }

  private textArray(value: unknown, maxItems: number, maxLength: number) {
    if (value == null) return [];
    if (!Array.isArray(value) || value.length > maxItems) {
      throw new BadRequestException('La lista de condiciones no es válida.');
    }
    return [
      ...new Set(
        value.map((item) => this.requiredText(item, maxLength, 'valor')),
      ),
    ];
  }

  private number(value: unknown, min: number, max: number, field: string) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < min || number > max) {
      throw new BadRequestException(`${field} no es válido.`);
    }
    return number;
  }

  private optionalNumber(
    value: unknown,
    min: number,
    max: number,
    field: string,
  ) {
    if (value == null || value === '') return null;
    return this.number(value, min, max, field);
  }

  private optionalInteger(value: unknown, min: number, field: string) {
    if (value == null || value === '') return null;
    const number = this.number(value, min, Number.MAX_SAFE_INTEGER, field);
    if (!Number.isInteger(number))
      throw new BadRequestException(`${field} debe ser entero.`);
    return number;
  }

  private optionalMoney(value: unknown) {
    if (value == null || value === '') return null;
    return this.money(this.number(value, 0, 1_000_000_000, 'monto'));
  }

  private money(value: number) {
    return Number(value.toFixed(2));
  }

  private page(value: unknown) {
    return Math.max(1, Math.floor(Number(value) || 1));
  }

  private limit(value: unknown) {
    return Math.min(50, Math.max(1, Math.floor(Number(value) || 20)));
  }

  private optionalCoordinate(
    value: unknown,
    min: number,
    max: number,
    field: string,
  ) {
    if (value == null || value === '') return undefined;
    return this.number(value, min, max, field);
  }

  private scalarText(value: unknown): string {
    if (typeof value === 'string') return value.trim();
    if (
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      typeof value === 'bigint'
    ) {
      return String(value).trim();
    }
    return '';
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  private productInput(value: unknown): ProductInput {
    if (!this.isRecord(value)) {
      throw new BadRequestException(
        'El producto de la promoción no es válido.',
      );
    }
    return {
      productId: this.requiredUuid(value.productId, 'productId'),
      quantity:
        value.quantity == null
          ? undefined
          : this.number(value.quantity, 0.01, 10_000, 'quantity'),
      role: typeof value.role === 'string' ? value.role : undefined,
    };
  }

  private conditionInput(value: unknown): ConditionInput {
    if (!this.isRecord(value)) {
      throw new BadRequestException(
        'La condición de la promoción no es válida.',
      );
    }
    return {
      key: typeof value.key === 'string' ? value.key : undefined,
      conditionKey:
        typeof value.conditionKey === 'string' ? value.conditionKey : undefined,
      operator: typeof value.operator === 'string' ? value.operator : undefined,
      value: value.value,
    };
  }

  private distanceKm(lat1: number, lon1: number, lat2: number, lon2: number) {
    if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return null;
    const radians = (degree: number) => (degree * Math.PI) / 180;
    const dLat = radians(lat2 - lat1);
    const dLon = radians(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(radians(lat1)) *
        Math.cos(radians(lat2)) *
        Math.sin(dLon / 2) ** 2;
    return Number(
      (6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(2),
    );
  }

  private normalizeCondition(condition: ConditionInput) {
    const conditionKey = this.requiredText(
      condition.key ?? condition.conditionKey,
      80,
      'condición',
    );
    const allowedKeys = [
      'category_ids',
      'minimum_quantity',
      'delivery_zone',
      'fulfillment_method',
    ];
    if (!allowedKeys.includes(conditionKey)) {
      throw new BadRequestException(
        `La condición ${conditionKey} no tiene un evaluador seguro.`,
      );
    }
    const operator = this.optionalText(condition.operator, 24) ?? 'eq';
    if (!['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in'].includes(operator)) {
      throw new BadRequestException(
        'El operador de la condición no es válido.',
      );
    }
    let value = condition.value;
    if (conditionKey === 'category_ids') {
      if (!Array.isArray(value) || value.length === 0) {
        throw new BadRequestException('Selecciona al menos una categoría.');
      }
      value = [
        ...new Set(value.map((item) => this.requiredUuid(item, 'categoryId'))),
      ];
    } else if (conditionKey === 'minimum_quantity') {
      value = this.number(value, 0.01, 10_000, 'minimum_quantity');
    } else if (conditionKey === 'delivery_zone') {
      value = this.textArray(Array.isArray(value) ? value : [value], 100, 180);
    } else if (
      conditionKey === 'fulfillment_method' &&
      !['pickup', 'delivery'].includes(String(value))
    ) {
      throw new BadRequestException('El método de entrega no es válido.');
    }
    return { conditionKey, operator, value };
  }
}
