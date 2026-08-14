import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import {
  Business,
  BusinessSchedule,
  Product,
} from '../entities/business.entity';
import { BusinessStory, StoryStatus } from './entities/story.entity';
import {
  DEFAULT_BUSINESS_TIMEZONE,
  MAX_STORY_LIFETIME_MS,
  StoryScheduleRow,
  StoryScheduleService,
  StoryScheduleWindow,
} from './story-schedule.service';
import { StoryLocation, StoryLocationService } from './story-location.service';

export type StoryActor = {
  actorId: string;
  businessIds: string[];
  isAdmin?: boolean;
};

@Injectable()
export class StoriesService {
  private readonly uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  constructor(
    @InjectRepository(BusinessStory)
    private readonly stories: Repository<BusinessStory>,
    @InjectRepository(BusinessSchedule)
    private readonly schedules: Repository<BusinessSchedule>,
    @InjectRepository(Business)
    private readonly businesses: Repository<Business>,
    @InjectRepository(Product)
    private readonly products: Repository<Product>,
    private readonly scheduleWindows: StoryScheduleService,
    private readonly storyLocations: StoryLocationService,
  ) {}

  async publicList(query: Record<string, unknown>) {
    const now = new Date();
    await this.refreshTimeStatuses(now);
    const page = this.page(query.page);
    const limit = this.limit(query.limit);
    const location = this.storyLocations.parse(query);
    const qb = this.stories
      .createQueryBuilder('story')
      .innerJoinAndSelect('story.business', 'business')
      .leftJoinAndSelect('story.branch', 'branch')
      .leftJoinAndSelect('story.product', 'product')
      .where('story.status = :active', { active: StoryStatus.ACTIVE })
      .andWhere('story.publishedAt <= :now', { now })
      .andWhere('story.expiresAt > :now', { now })
      .andWhere('business.isActive = true')
      .andWhere('business.isApproved = true')
      .andWhere(
        '(branch.id IS NULL OR (branch.isActive = true AND branch.isApproved = true))',
      );
    const businessId = this.optionalUuid(query.businessId, 'businessId');
    const branchId = this.optionalUuid(query.branchId, 'branchId');
    if (businessId)
      qb.andWhere('story.businessId = :businessId', { businessId });
    if (branchId) qb.andWhere('story.branchId = :branchId', { branchId });
    if (location) this.storyLocations.apply(qb, location, branchId !== null);
    qb.orderBy('story.publishedAt', 'DESC')
      .addOrderBy('story.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);
    const [rows, total] = await qb.getManyAndCount();
    return {
      items: rows.map((story) => this.view(story, now, location)),
      page,
      limit,
      total,
    };
  }

  async publicDetail(id: string) {
    this.requiredUuid(id, 'id');
    const now = new Date();
    await this.refreshTimeStatuses(now);
    const story = await this.stories.findOne({
      where: { id },
      relations: { business: true, branch: true, product: true },
    });
    if (
      !story ||
      !story.business?.isActive ||
      !story.business.isApproved ||
      (story.branch && (!story.branch.isActive || !story.branch.isApproved)) ||
      !this.scheduleWindows.isStoryPubliclyActive(
        story.status,
        story.publishedAt,
        story.expiresAt,
        now,
      )
    ) {
      throw new NotFoundException('Historia no encontrada.');
    }
    return this.view(story, now);
  }

  async partnerList(actor: StoryActor, query: Record<string, unknown>) {
    await this.refreshTimeStatuses(new Date());
    const page = this.page(query.page);
    const limit = this.limit(query.limit);
    const businessId = this.optionalUuid(query.businessId, 'businessId');
    if (businessId) this.assertActorBusiness(actor, businessId);
    const qb = this.stories
      .createQueryBuilder('story')
      .innerJoinAndSelect('story.business', 'business')
      .leftJoinAndSelect('story.branch', 'branch')
      .leftJoinAndSelect('story.product', 'product');
    if (businessId) {
      qb.where('story.businessId = :businessId', { businessId });
    } else if (!actor.isAdmin) {
      const allowed = this.actorBusinessIds(actor);
      qb.where('story.businessId IN (:...allowed)', { allowed });
    }
    const status = this.optionalStatus(query.status);
    if (status) qb.andWhere('story.status = :status', { status });
    const branchId = this.optionalUuid(query.branchId, 'branchId');
    if (branchId) {
      this.assertActorBusiness(actor, branchId);
      qb.andWhere('story.branchId = :branchId', { branchId });
    }
    qb.orderBy('story.updatedAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);
    const [rows, total] = await qb.getManyAndCount();
    return { items: rows.map((story) => this.view(story)), page, limit, total };
  }

  async partnerDetail(actor: StoryActor, id: string) {
    return this.view(await this.findOwned(actor, id));
  }

  async create(actor: StoryActor, input: Record<string, unknown>) {
    const businessId = this.requiredUuid(input.businessId, 'businessId');
    this.assertActorBusiness(actor, businessId);
    let business = await this.assertBusinessExists(businessId);
    const branchId = this.optionalUuid(input.branchId, 'branchId');
    if (branchId) {
      this.assertActorBusiness(actor, branchId);
      await this.assertBusinessExists(branchId);
    }
    const product = await this.resolveProduct(
      this.optionalUuid(input.productId, 'productId'),
      businessId,
      branchId,
    );
    const requestedStatus =
      this.optionalStatus(input.status) ?? StoryStatus.DRAFT;
    if ([StoryStatus.EXPIRED, StoryStatus.ENDED].includes(requestedStatus)) {
      throw new BadRequestException(
        'Una historia nueva no puede estar finalizada.',
      );
    }
    const story = this.stories.create({
      businessId,
      branchId,
      productId: product?.id ?? null,
      imageUrl: this.requiredText(input.imageUrl, 'imageUrl', 5_000_000),
      title: this.optionalText(input.title, 180),
      caption: this.optionalText(input.caption, 4000),
      status: StoryStatus.DRAFT,
      publishedAt: null,
      scheduledAt: null,
      expiresAt: null,
      businessScheduleReference: null,
      createdByUserId: actor.actorId || null,
    });
    let saved = await this.stories.save(story);
    if (requestedStatus === StoryStatus.ACTIVE) {
      business = await this.assertPublishableBusiness(businessId, true);
      if (branchId) await this.assertPublishableBusiness(branchId, true);
      saved = await this.applyPublication(
        saved,
        new Date(),
        new Date(),
        business,
      );
    } else if (requestedStatus === StoryStatus.SCHEDULED || input.scheduledAt) {
      business = await this.assertPublishableBusiness(businessId, true);
      if (branchId) await this.assertPublishableBusiness(branchId, true);
      const scheduledAt = this.futureOrNow(input.scheduledAt);
      saved = await this.applyPublication(
        saved,
        scheduledAt,
        new Date(),
        business,
      );
    }
    return this.view(await this.reload(saved.id));
  }

  async update(actor: StoryActor, id: string, input: Record<string, unknown>) {
    const story = await this.findOwned(actor, id);
    if ([StoryStatus.EXPIRED, StoryStatus.ENDED].includes(story.status)) {
      throw new ConflictException(
        'Una historia finalizada no puede editarse; cree una nueva.',
      );
    }
    if (
      typeof input.businessId === 'string' &&
      input.businessId !== story.businessId
    ) {
      throw new BadRequestException('No se puede transferir una historia.');
    }
    const branchId = Object.prototype.hasOwnProperty.call(input, 'branchId')
      ? this.optionalUuid(input.branchId, 'branchId')
      : story.branchId;
    if (branchId) {
      this.assertActorBusiness(actor, branchId);
      await this.assertBusinessExists(branchId);
    }
    const productId = Object.prototype.hasOwnProperty.call(input, 'productId')
      ? this.optionalUuid(input.productId, 'productId')
      : story.productId;
    const product = await this.resolveProduct(
      productId,
      story.businessId,
      branchId,
    );
    if (input.imageUrl !== undefined) {
      story.imageUrl = this.requiredText(input.imageUrl, 'imageUrl', 5_000_000);
    }
    if (input.title !== undefined)
      story.title = this.optionalText(input.title, 180);
    if (input.caption !== undefined) {
      story.caption = this.optionalText(input.caption, 4000);
    }
    story.branchId = branchId;
    story.productId = product?.id ?? null;
    const requestedStatus = this.optionalStatus(input.status) ?? story.status;
    if ([StoryStatus.EXPIRED, StoryStatus.ENDED].includes(requestedStatus)) {
      throw new BadRequestException(
        'Use la accion end para finalizar la historia.',
      );
    }
    await this.stories.save(story);
    if (requestedStatus === StoryStatus.DRAFT) {
      await this.toDraft(story);
    } else {
      const business = await this.assertPublishableBusiness(
        story.businessId,
        true,
      );
      if (branchId) await this.assertPublishableBusiness(branchId, true);
      if (requestedStatus === StoryStatus.ACTIVE) {
        if (story.status === StoryStatus.ACTIVE && story.publishedAt) {
          await this.recomputeActiveWindow(story, new Date(), business);
        } else {
          await this.applyPublication(story, new Date(), new Date(), business);
        }
      } else if (
        requestedStatus === StoryStatus.SCHEDULED ||
        input.scheduledAt !== undefined
      ) {
        await this.applyPublication(
          story,
          this.futureOrNow(input.scheduledAt ?? story.scheduledAt),
          new Date(),
          business,
        );
      }
    }
    return this.view(await this.reload(story.id));
  }

  async publish(actor: StoryActor, id: string) {
    const story = await this.findOwned(actor, id);
    if ([StoryStatus.EXPIRED, StoryStatus.ENDED].includes(story.status)) {
      throw new ConflictException('La historia ya finalizo.');
    }
    const business = await this.assertPublishableBusiness(
      story.businessId,
      true,
    );
    if (story.branchId)
      await this.assertPublishableBusiness(story.branchId, true);
    if (story.status === StoryStatus.ACTIVE && story.publishedAt) {
      await this.recomputeActiveWindow(story, new Date(), business);
    } else {
      await this.applyPublication(story, new Date(), new Date(), business);
    }
    return this.view(await this.reload(story.id));
  }

  async pause(actor: StoryActor, id: string) {
    const story = await this.findOwned(actor, id);
    if ([StoryStatus.EXPIRED, StoryStatus.ENDED].includes(story.status)) {
      throw new ConflictException('La historia ya finalizo.');
    }
    await this.toDraft(story);
    return this.view(await this.reload(story.id));
  }

  async end(actor: StoryActor, id: string) {
    const story = await this.findOwned(actor, id);
    story.status = StoryStatus.ENDED;
    story.expiresAt = story.expiresAt ?? new Date();
    await this.stories.save(story);
    return this.view(await this.reload(story.id));
  }

  async getSchedules(
    actor: StoryActor,
    businessIdValue: string,
    query: Record<string, unknown>,
  ) {
    const businessId = this.requiredUuid(businessIdValue, 'businessId');
    this.assertActorBusiness(actor, businessId);
    const branchId = this.optionalUuid(query.branchId, 'branchId');
    if (branchId) this.assertActorBusiness(actor, branchId);
    await this.assertBusinessExists(businessId);
    const rows = await this.schedules.find({
      where: {
        businessId,
        branchId: branchId ?? IsNull(),
      },
      order: { specialDate: 'ASC', dayOfWeek: 'ASC', openTime: 'ASC' },
    });
    return {
      businessId,
      branchId,
      timezone:
        rows.find((row) => row.timezone)?.timezone ??
        (await this.businesses.findOneBy({ id: businessId }))?.timezone ??
        DEFAULT_BUSINESS_TIMEZONE,
      schedules: rows.map((row) => this.scheduleView(row)),
    };
  }

  async putSchedules(
    actor: StoryActor,
    businessIdValue: string,
    input: Record<string, unknown>,
  ) {
    const businessId = this.requiredUuid(businessIdValue, 'businessId');
    this.assertActorBusiness(actor, businessId);
    const branchId = this.optionalUuid(input.branchId, 'branchId');
    if (branchId) {
      this.assertActorBusiness(actor, branchId);
      await this.assertBusinessExists(branchId);
    }
    const business = await this.assertBusinessExists(businessId);
    const timezone = this.scheduleWindows.validTimezone(
      this.optionalText(input.timezone, 80) ||
        business.timezone ||
        DEFAULT_BUSINESS_TIMEZONE,
    );
    if (!Array.isArray(input.schedules) || input.schedules.length > 100) {
      throw new BadRequestException(
        'schedules debe contener entre 0 y 100 filas.',
      );
    }
    const normalized = input.schedules.map((value, index) => {
      if (!value || typeof value !== 'object') {
        throw new BadRequestException(`Horario ${index + 1} invalido.`);
      }
      const row = value as Record<string, unknown>;
      const schedule: StoryScheduleRow = {
        businessId,
        branchId,
        dayOfWeek:
          row.dayOfWeek === null || row.dayOfWeek === undefined
            ? null
            : Number(row.dayOfWeek),
        openTime: this.nullableText(row.openTime, 8),
        closeTime: this.nullableText(row.closeTime, 8),
        isOpen: row.isOpen === undefined ? true : Boolean(row.isOpen),
        is24Hours: Boolean(row.is24Hours),
        timezone: this.scheduleWindows.validTimezone(
          this.optionalText(row.timezone, 80) || timezone,
        ),
        specialDate: this.nullableText(row.specialDate, 10),
        closedOverride: Boolean(row.closedOverride),
      };
      this.scheduleWindows.assertScheduleRow(schedule);
      return schedule;
    });
    await this.schedules.manager.transaction(async (manager) => {
      await manager.getRepository(BusinessSchedule).delete({
        businessId,
        branchId: branchId ?? IsNull(),
      });
      if (normalized.length > 0) {
        await manager.getRepository(BusinessSchedule).save(
          normalized.map((row) =>
            manager.getRepository(BusinessSchedule).create({
              ...row,
              timezone: row.timezone ?? timezone,
            }),
          ),
        );
      }
      if (!branchId && business.timezone !== timezone) {
        await manager.getRepository(Business).update(businessId, { timezone });
      }
    });
    await this.reconcileStoriesAfterScheduleChange(
      businessId,
      branchId,
      new Date(),
    );
    return this.getSchedules(actor, businessId, { branchId });
  }

  async refreshTimeStatuses(now = new Date()): Promise<void> {
    await this.stories
      .createQueryBuilder()
      .update(BusinessStory)
      .set({ status: StoryStatus.EXPIRED })
      .where('status IN (:...expirable)', {
        expirable: [StoryStatus.ACTIVE, StoryStatus.SCHEDULED],
      })
      .andWhere('"expiresAt" <= :now', { now })
      .execute();
    const due = await this.stories
      .createQueryBuilder('story')
      .innerJoinAndSelect('story.business', 'business')
      .leftJoinAndSelect('story.branch', 'branch')
      .where('story.status = :scheduled', { scheduled: StoryStatus.SCHEDULED })
      .andWhere('story.scheduledAt <= :now', { now })
      .getMany();
    for (const story of due) {
      if (
        !story.business.isActive ||
        !story.business.isApproved ||
        (story.branch && (!story.branch.isActive || !story.branch.isApproved))
      ) {
        await this.toDraft(story);
        continue;
      }
      const window = await this.resolveForStory(story, now, story.business);
      if (!window) {
        await this.toDraft(story);
        continue;
      }
      await this.applyPublication(story, now, now, story.business);
    }
  }

  private async applyPublication(
    story: BusinessStory,
    desiredAt: Date,
    now: Date,
    business: Business,
  ): Promise<BusinessStory> {
    const window = await this.resolveForStory(story, desiredAt, business);
    if (!window) {
      throw new ConflictException(
        'No existe una proxima apertura en el horario configurado.',
      );
    }
    const startsAt = window.isOpenNow ? desiredAt : window.startsAt;
    const shouldActivate =
      startsAt.getTime() <= now.getTime() && window.isOpenNow;
    story.status = shouldActivate ? StoryStatus.ACTIVE : StoryStatus.SCHEDULED;
    story.scheduledAt = shouldActivate ? null : startsAt;
    story.publishedAt = shouldActivate ? now : null;
    const maximumEnd = new Date(startsAt.getTime() + MAX_STORY_LIFETIME_MS);
    story.expiresAt = new Date(
      Math.min(window.closesAt.getTime(), maximumEnd.getTime()),
    );
    story.businessScheduleReference = {
      ...window.reference,
      requestedAt: desiredAt.toISOString(),
    };
    return this.stories.save(story);
  }

  private async recomputeActiveWindow(
    story: BusinessStory,
    now: Date,
    business: Business,
  ): Promise<BusinessStory> {
    const window = await this.resolveForStory(story, now, business);
    if (!window?.isOpenNow) {
      story.status = StoryStatus.EXPIRED;
      story.expiresAt = now;
      return this.stories.save(story);
    }
    const publishedAt = story.publishedAt ?? now;
    story.expiresAt = new Date(
      Math.min(
        window.closesAt.getTime(),
        publishedAt.getTime() + MAX_STORY_LIFETIME_MS,
      ),
    );
    story.businessScheduleReference = window.reference;
    return this.stories.save(story);
  }

  private async resolveForStory(
    story: BusinessStory,
    at: Date,
    business: Business,
  ): Promise<StoryScheduleWindow | null> {
    const all = await this.schedules.find({
      where: { businessId: story.businessId },
    });
    const selected = this.scheduleWindows.selectBranchSchedules(
      all,
      story.branchId,
    );
    if (selected.length > 0) {
      return this.scheduleWindows.resolveWindow(
        selected,
        at,
        business.timezone || DEFAULT_BUSINESS_TIMEZONE,
      );
    }
    if (!business.isOpen) return null;
    const synthetic: StoryScheduleRow[] = Array.from(
      { length: 7 },
      (_, day) => ({
        id: 'legacy-business-is-open',
        businessId: story.businessId,
        branchId: story.branchId,
        dayOfWeek: day,
        isOpen: true,
        is24Hours: true,
        openTime: '00:00',
        closeTime: '00:00',
        timezone: business.timezone || DEFAULT_BUSINESS_TIMEZONE,
      }),
    );
    return this.scheduleWindows.resolveWindow(synthetic, at, business.timezone);
  }

  private async reconcileStoriesAfterScheduleChange(
    businessId: string,
    branchId: string | null,
    now: Date,
  ): Promise<void> {
    const qb = this.stories
      .createQueryBuilder('story')
      .innerJoinAndSelect('story.business', 'business')
      .where('story.businessId = :businessId', { businessId })
      .andWhere('story.status IN (:...statuses)', {
        statuses: [StoryStatus.ACTIVE, StoryStatus.SCHEDULED],
      });
    if (branchId) qb.andWhere('story.branchId = :branchId', { branchId });
    const rows = await qb.getMany();
    for (const story of rows) {
      if (story.status === StoryStatus.ACTIVE) {
        await this.recomputeActiveWindow(story, now, story.business);
      } else {
        const desiredAt =
          story.scheduledAt && story.scheduledAt > now
            ? story.scheduledAt
            : now;
        const window = await this.resolveForStory(
          story,
          desiredAt,
          story.business,
        );
        if (!window) {
          await this.toDraft(story);
          continue;
        }
        await this.applyPublication(story, desiredAt, now, story.business);
      }
    }
  }

  private async findOwned(actor: StoryActor, id: string) {
    this.requiredUuid(id, 'id');
    const story = await this.stories.findOne({
      where: { id },
      relations: { business: true, branch: true, product: true },
    });
    if (!story) throw new NotFoundException('Historia no encontrada.');
    this.assertActorBusiness(actor, story.businessId);
    if (story.branchId) this.assertActorBusiness(actor, story.branchId);
    return story;
  }

  private async reload(id: string) {
    return this.stories.findOneOrFail({
      where: { id },
      relations: { business: true, branch: true, product: true },
    });
  }

  private async resolveProduct(
    productId: string | null,
    businessId: string,
    branchId: string | null,
  ): Promise<Product | null> {
    if (!productId) return null;
    const product = await this.products.findOne({
      where: { id: productId },
      relations: { business: true },
    });
    if (
      !product ||
      ![businessId, branchId].filter(Boolean).includes(product.business?.id)
    ) {
      throw new BadRequestException(
        'El producto no pertenece al negocio o sucursal.',
      );
    }
    return product;
  }

  private async assertPublishableBusiness(id: string, publishing: boolean) {
    const business = await this.assertBusinessExists(id);
    if (!business.isActive || !business.isApproved) {
      throw new ForbiddenException(
        publishing
          ? 'Un negocio suspendido o no aprobado no puede publicar historias.'
          : 'El negocio esta suspendido o no aprobado.',
      );
    }
    return business;
  }

  private async assertBusinessExists(id: string) {
    const business = await this.businesses.findOneBy({ id });
    if (!business) throw new NotFoundException('Negocio no encontrado.');
    return business;
  }

  private async toDraft(story: BusinessStory) {
    story.status = StoryStatus.DRAFT;
    story.publishedAt = null;
    story.scheduledAt = null;
    story.expiresAt = null;
    story.businessScheduleReference = null;
    return this.stories.save(story);
  }

  private view(
    story: BusinessStory,
    now = new Date(),
    location: StoryLocation | null = null,
  ) {
    const product = story.product
      ? {
          id: story.product.id,
          name: story.product.name,
          description: story.product.description,
          price: Number(story.product.price),
          imageUrl: story.product.imageUrl,
          isAvailable: story.product.isAvailable,
          stock: story.product.stock,
        }
      : null;
    const locationBusiness = story.branch ?? story.business;
    const distanceKm =
      location && locationBusiness
        ? this.storyLocations.distanceKm(
            location.latitude,
            location.longitude,
            Number(locationBusiness.latitude),
            Number(locationBusiness.longitude),
          )
        : null;
    return {
      id: story.id,
      businessId: story.businessId,
      branchId: story.branchId,
      productId: story.productId,
      imageUrl: story.imageUrl,
      title: story.title,
      caption: story.caption,
      status: story.status,
      publishedAt: story.publishedAt,
      scheduledAt: story.scheduledAt,
      expiresAt: story.expiresAt,
      businessScheduleReference: story.businessScheduleReference,
      distanceKm,
      business: story.business
        ? {
            id: story.business.id,
            name: story.business.name,
            category: story.business.category,
            businessTypeCode: story.business.businessTypeCode,
            imageUrl: story.business.imageUrl,
            iconKey: story.business.iconKey,
            isOpen: story.business.isOpen,
            latitude: story.business.latitude,
            longitude: story.business.longitude,
          }
        : null,
      branch: story.branch
        ? {
            id: story.branch.id,
            name: story.branch.name,
            imageUrl: story.branch.imageUrl,
            isOpen: story.branch.isOpen,
            latitude: story.branch.latitude,
            longitude: story.branch.longitude,
          }
        : null,
      product,
      canOrder:
        Boolean(product) &&
        product?.isAvailable === true &&
        (product.stock === null || Number(product.stock) > 0) &&
        story.status === StoryStatus.ACTIVE &&
        Boolean(story.expiresAt && story.expiresAt > now),
      createdAt: story.createdAt,
      updatedAt: story.updatedAt,
    };
  }

  private scheduleView(row: BusinessSchedule) {
    return {
      id: row.id,
      businessId: row.businessId,
      branchId: row.branchId,
      dayOfWeek: row.dayOfWeek,
      openTime: row.openTime,
      closeTime: row.closeTime,
      isOpen: row.isOpen,
      is24Hours: row.is24Hours,
      timezone: row.timezone,
      specialDate: row.specialDate,
      closedOverride: row.closedOverride,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private assertActorBusiness(actor: StoryActor, businessId: string) {
    if (actor?.isAdmin) return;
    if (!this.actorBusinessIds(actor).includes(businessId)) {
      throw new ForbiddenException('No puede administrar este negocio.');
    }
  }

  private actorBusinessIds(actor: StoryActor): string[] {
    const ids = [
      ...new Set((actor?.businessIds ?? []).map(String).filter(Boolean)),
    ];
    if (!actor?.isAdmin && ids.length === 0) {
      throw new ForbiddenException('El token no tiene negocios asignados.');
    }
    return ids;
  }

  private requiredUuid(value: unknown, field: string): string {
    const parsed = this.scalarText(value).trim();
    if (!this.uuid.test(parsed)) {
      throw new BadRequestException(`${field} debe ser UUID.`);
    }
    return parsed;
  }

  private optionalUuid(value: unknown, field: string): string | null {
    if (
      value === null ||
      value === undefined ||
      this.scalarText(value).trim() === ''
    )
      return null;
    return this.requiredUuid(value, field);
  }

  private requiredText(value: unknown, field: string, max: number): string {
    const text = this.scalarText(value).trim();
    if (!text || text.length > max) {
      throw new BadRequestException(`${field} es obligatorio (maximo ${max}).`);
    }
    return text;
  }

  private optionalText(value: unknown, max: number): string {
    const text = this.scalarText(value).trim();
    if (text.length > max)
      throw new BadRequestException(`Texto excede ${max}.`);
    return text;
  }

  private nullableText(value: unknown, max: number): string | null {
    const text = this.optionalText(value, max);
    return text || null;
  }

  private futureOrNow(value: unknown): Date {
    if (value === null || value === undefined || value === '')
      return new Date();
    const date =
      value instanceof Date
        ? new Date(value)
        : new Date(this.scalarText(value));
    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException('scheduledAt no es una fecha valida.');
    }
    return date;
  }

  private optionalStatus(value: unknown): StoryStatus | null {
    if (
      value === null ||
      value === undefined ||
      this.scalarText(value).trim() === ''
    )
      return null;
    if (!Object.values(StoryStatus).includes(value as StoryStatus)) {
      throw new BadRequestException('Estado de historia invalido.');
    }
    return value as StoryStatus;
  }

  private page(value: unknown): number {
    const page = Number(value ?? 1);
    return Number.isInteger(page) && page > 0 ? page : 1;
  }

  private limit(value: unknown): number {
    const limit = Number(value ?? 20);
    return Number.isInteger(limit) && limit > 0 ? Math.min(limit, 50) : 20;
  }

  private scalarText(value: unknown): string {
    return typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
      ? String(value)
      : '';
  }
}
