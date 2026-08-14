import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { EntityManager } from 'typeorm';

export interface PromotionSelection {
  promotionId: string;
  quantity: number;
}

export interface PromotionQuoteItem {
  productId: string;
  quantity: number;
  productName?: string;
  price?: number;
  categoryId?: string | null;
}

export interface PromotionQuoteInput {
  businessId: string;
  branchId?: string | null;
  userId: string;
  orderId?: string;
  items: PromotionQuoteItem[];
  promotionIds?: string[];
  promotionSelections?: Array<{ promotionId: string; quantity?: number }>;
  deliveryFee?: number;
  latitude?: number | null;
  longitude?: number | null;
  deliveryZone?: string | null;
  fulfillmentMethod?: string | null;
}

export interface AppliedPromotion {
  promotionId: string;
  type: string;
  name: string;
  quantity: number;
  productDiscount: number;
  deliveryDiscount: number;
  totalBenefit: number;
  reason: string;
  isStackable: boolean;
  allowWithFreeDelivery: boolean;
  productIds: string[];
}

export interface PromotionCalculation {
  valid: boolean;
  requestedPromotions: PromotionSelection[];
  appliedPromotions: AppliedPromotion[];
  rejectedPromotions: Array<{
    promotionId: string;
    code: string;
    reason: string;
  }>;
  subtotal: number;
  productDiscount: number;
  deliveryFeeOriginal: number;
  deliveryDiscount: number;
  deliveryFeeFinal: number;
  total: number;
  validatedAt: Date;
}

type PromotionRow = Record<string, any> & {
  id: string;
  businessId: string;
  type: string;
  status: string;
  scope: string;
  name: string;
  discountMethod: string | null;
  discountPercent: number | null;
  discountAmount: number | null;
  promotionalPrice: number | null;
  minPurchase: number;
  maxDiscount: number | null;
  stock: number | null;
  useLimit: number | null;
  perCustomerLimit: number | null;
  deliveryRadiusKm: number | null;
  deliveryZones: string[];
  daysOfWeek: number[];
  dailyStartTime: string | null;
  dailyEndTime: string | null;
  startsAt: Date;
  endsAt: Date;
  isStackable: boolean;
  allowWithFreeDelivery: boolean;
};

type Candidate = AppliedPromotion & { promotion: PromotionRow };

@Injectable()
export class PromotionPricingService {
  private readonly uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  private readonly timezone =
    process.env.PROMOTION_TIMEZONE || 'America/La_Paz';

  async quote(manager: EntityManager, input: PromotionQuoteInput) {
    const items = await this.hydrateItems(
      manager,
      input.businessId,
      input.items,
      false,
    );
    return this.calculate(manager, { ...input, items }, false);
  }

  async calculate(
    manager: EntityManager,
    input: PromotionQuoteInput,
    lockPromotions: boolean,
  ): Promise<PromotionCalculation> {
    const businessId = this.requiredUuid(input.businessId, 'businessId');
    const userId = String(input.userId ?? '').trim();
    if (!userId)
      throw new BadRequestException('La promoción requiere un usuario.');
    const items = await this.hydrateItems(
      manager,
      businessId,
      input.items,
      lockPromotions,
    );
    const subtotal = this.money(
      items.reduce((sum, item) => sum + Number(item.price) * item.quantity, 0),
    );
    const deliveryFee = this.money(
      this.nonNegative(input.deliveryFee ?? 0, 'deliveryFee'),
    );
    const explicit =
      input.promotionSelections !== undefined ||
      input.promotionIds !== undefined;
    let selections = this.selections(input);
    let promotions: PromotionRow[];
    if (explicit) {
      promotions = await this.loadPromotions(
        manager,
        selections.map((selection) => selection.promotionId),
        businessId,
        lockPromotions,
      );
    } else {
      promotions = await this.loadAutoPromotions(
        manager,
        businessId,
        lockPromotions,
      );
      selections = promotions.map((promotion) => ({
        promotionId: promotion.id,
        quantity: 1,
      }));
    }
    if (selections.length > 20) {
      throw new BadRequestException(
        'No se pueden evaluar más de 20 promociones.',
      );
    }
    const promotionIds = promotions.map((promotion) => promotion.id);
    const [productRows, branchRows, conditionRows, usageRows, businessRows] =
      await Promise.all([
        this.promotionProducts(manager, promotionIds),
        this.promotionBranches(manager, promotionIds),
        this.promotionConditions(manager, promotionIds),
        this.promotionUsages(manager, promotionIds, userId, input.orderId),
        manager.query<Array<Record<string, unknown>>>(
          `SELECT id::text AS id, latitude::float8 AS latitude,
                  longitude::float8 AS longitude, zone
           FROM businesses
           WHERE id = $1::uuid AND "isActive" = true AND "isApproved" = true`,
          [businessId],
        ),
      ]);
    if (!businessRows[0]) {
      throw new ConflictException('El negocio ya no está disponible.');
    }
    const byId = new Map(
      promotions.map((promotion) => [promotion.id, promotion]),
    );
    const productsByPromotion = this.group(productRows, 'promotionId');
    const branchesByPromotion = this.group(branchRows, 'promotionId');
    const conditionsByPromotion = this.group(conditionRows, 'promotionId');
    const usageByPromotion = new Map(
      usageRows.map((usage) => [usage.promotionId, usage]),
    );
    const rejected: PromotionCalculation['rejectedPromotions'] = [];
    const candidates: Candidate[] = [];

    for (const selection of selections) {
      const promotion = byId.get(selection.promotionId);
      if (!promotion) {
        rejected.push(
          this.rejection(
            selection.promotionId,
            'not_found',
            'Promoción no disponible.',
          ),
        );
        continue;
      }
      const validation = this.validatePromotion({
        promotion,
        selection,
        items,
        subtotal,
        input,
        business: businessRows[0],
        products: productsByPromotion.get(promotion.id) ?? [],
        branches: branchesByPromotion.get(promotion.id) ?? [],
        conditions: conditionsByPromotion.get(promotion.id) ?? [],
        usage: usageByPromotion.get(promotion.id),
      });
      if ('code' in validation) {
        rejected.push(
          this.rejection(promotion.id, validation.code, validation.reason),
        );
      } else {
        candidates.push(validation);
      }
    }

    const applied: Candidate[] = [];
    const sorted = candidates.sort(
      (left, right) => right.totalBenefit - left.totalBenefit,
    );
    const hasNonStackable = sorted.some((candidate) => !candidate.isStackable);
    if (hasNonStackable && sorted.length) {
      const winner = sorted[0];
      applied.push(winner);
      for (const candidate of sorted.slice(1)) {
        rejected.push(
          this.rejection(
            candidate.promotionId,
            'not_stackable',
            `No se acumula con ${winner.name}.`,
          ),
        );
      }
    } else {
      const discountedProducts = new Set<string>();
      for (const candidate of sorted) {
        const freeDelivery = candidate.type === 'free_delivery';
        const overlaps =
          !freeDelivery &&
          candidate.productIds.some((productId) =>
            discountedProducts.has(productId),
          );
        if (overlaps) {
          rejected.push(
            this.rejection(
              candidate.promotionId,
              'product_already_discounted',
              'Un producto no puede recibir dos descuentos incompatibles.',
            ),
          );
          continue;
        }
        const combinesWithFree = applied.some(
          (current) => current.type === 'free_delivery' || freeDelivery,
        );
        if (
          combinesWithFree &&
          (!candidate.allowWithFreeDelivery ||
            applied.some((current) => !current.allowWithFreeDelivery))
        ) {
          rejected.push(
            this.rejection(
              candidate.promotionId,
              'free_delivery_not_combinable',
              'El envío gratis no se acumula con este descuento.',
            ),
          );
          continue;
        }
        applied.push(candidate);
        if (!freeDelivery) {
          for (const productId of candidate.productIds)
            discountedProducts.add(productId);
        }
      }
    }

    const productDiscount = this.money(
      Math.min(
        subtotal,
        applied.reduce((sum, promotion) => sum + promotion.productDiscount, 0),
      ),
    );
    const deliveryDiscount = this.money(
      Math.min(
        deliveryFee,
        applied.reduce((sum, promotion) => sum + promotion.deliveryDiscount, 0),
      ),
    );
    const deliveryFeeFinal = this.money(
      Math.max(0, deliveryFee - deliveryDiscount),
    );
    return {
      valid: explicit ? rejected.length === 0 : true,
      requestedPromotions: applied.map((promotion) => ({
        promotionId: promotion.promotionId,
        quantity: promotion.quantity,
      })),
      appliedPromotions: applied.map((candidate) => {
        const result: AppliedPromotion = {
          promotionId: candidate.promotionId,
          type: candidate.type,
          name: candidate.name,
          quantity: candidate.quantity,
          productDiscount: candidate.productDiscount,
          deliveryDiscount: candidate.deliveryDiscount,
          totalBenefit: candidate.totalBenefit,
          reason: candidate.reason,
          isStackable: candidate.isStackable,
          allowWithFreeDelivery: candidate.allowWithFreeDelivery,
          productIds: candidate.productIds,
        };
        return result;
      }),
      rejectedPromotions: explicit ? rejected : [],
      subtotal,
      productDiscount,
      deliveryFeeOriginal: deliveryFee,
      deliveryDiscount,
      deliveryFeeFinal,
      total: this.money(
        Math.max(0, subtotal - productDiscount + deliveryFeeFinal),
      ),
      validatedAt: new Date(),
    };
  }

  async reserve(
    manager: EntityManager,
    orderId: string,
    userId: string,
    calculation: PromotionCalculation,
  ) {
    for (const applied of calculation.appliedPromotions) {
      const existing: Array<{ id: string; quantity: number; status: string }> =
        await manager.query(
          `SELECT id::text AS id, quantity, status
           FROM promotion_usages
           WHERE "promotionId" = $1::uuid AND "orderId" = $2
           FOR UPDATE`,
          [applied.promotionId, orderId],
        );
      if (!existing[0]) {
        const updated: Array<{ id: string }> = await manager.query(
          `UPDATE promotions
           SET stock = CASE WHEN stock IS NULL THEN NULL ELSE stock - $2 END,
               version = version + 1,
               "updatedAt" = NOW()
           WHERE id = $1::uuid AND (stock IS NULL OR stock >= $2)
           RETURNING id::text AS id`,
          [applied.promotionId, applied.quantity],
        );
        if (!updated[0]) {
          throw new ConflictException(
            `La promoción ${applied.name} se quedó sin stock.`,
          );
        }
        await manager.query(
          `INSERT INTO promotion_usages
             (id, "promotionId", "orderId", "userId", quantity,
              "productDiscount", "deliveryDiscount", "orderSubtotal", status,
              "redeemedAt", "createdAt", "updatedAt")
           VALUES (gen_random_uuid(), $1::uuid, $2, $3, $4, $5, $6, $7,
                   'reserved', NULL, NOW(), NOW())`,
          [
            applied.promotionId,
            orderId,
            userId,
            applied.quantity,
            applied.productDiscount,
            applied.deliveryDiscount,
            calculation.subtotal,
          ],
        );
      } else {
        await manager.query(
          `UPDATE promotion_usages
           SET "productDiscount" = $3,
               "deliveryDiscount" = $4,
               "orderSubtotal" = $5,
               "updatedAt" = NOW()
           WHERE "promotionId" = $1::uuid AND "orderId" = $2`,
          [
            applied.promotionId,
            orderId,
            applied.productDiscount,
            applied.deliveryDiscount,
            calculation.subtotal,
          ],
        );
      }
    }
  }

  async redeem(
    manager: EntityManager,
    orderId: string,
    calculation: PromotionCalculation,
  ) {
    for (const applied of calculation.appliedPromotions) {
      await manager.query(
        `UPDATE promotion_usages
         SET status = 'redeemed',
             "productDiscount" = $3,
             "deliveryDiscount" = $4,
             "redeemedAt" = COALESCE("redeemedAt", NOW()),
             "updatedAt" = NOW()
         WHERE "promotionId" = $1::uuid AND "orderId" = $2`,
        [
          applied.promotionId,
          orderId,
          applied.productDiscount,
          applied.deliveryDiscount,
        ],
      );
    }
  }

  async release(manager: EntityManager, orderId: string) {
    const usages: Array<{ promotionId: string; quantity: number }> =
      await manager.query(
        `SELECT "promotionId"::text AS "promotionId", quantity
       FROM promotion_usages
       WHERE "orderId" = $1 AND status IN ('reserved', 'redeemed')
       FOR UPDATE`,
        [orderId],
      );
    for (const usage of usages) {
      await manager.query(
        `UPDATE promotions
         SET stock = CASE WHEN stock IS NULL THEN NULL ELSE stock + $2 END,
             version = version + 1,
             "updatedAt" = NOW()
         WHERE id = $1::uuid`,
        [usage.promotionId, usage.quantity],
      );
    }
    if (usages.length) {
      await manager.query(
        `UPDATE promotion_usages
         SET status = 'released', "updatedAt" = NOW()
         WHERE "orderId" = $1 AND status IN ('reserved', 'redeemed')`,
        [orderId],
      );
    }
  }

  private validatePromotion(context: {
    promotion: PromotionRow;
    selection: PromotionSelection;
    items: Required<PromotionQuoteItem>[];
    subtotal: number;
    input: PromotionQuoteInput;
    business: Record<string, any>;
    products: Array<Record<string, any>>;
    branches: Array<Record<string, any>>;
    conditions: Array<Record<string, any>>;
    usage?: Record<string, any>;
  }): Candidate | { code: string; reason: string } {
    const {
      promotion,
      selection,
      items,
      subtotal,
      input,
      business,
      products,
      branches,
      conditions,
      usage,
    } = context;
    const now = new Date();
    if (
      promotion.status !== 'active' ||
      new Date(promotion.startsAt).getTime() > now.getTime() ||
      new Date(promotion.endsAt).getTime() <= now.getTime()
    )
      return {
        code: 'expired_or_inactive',
        reason: 'La promoción venció o está inactiva.',
      };
    const branchId = input.branchId || input.businessId;
    if (
      !branches.some((branch) => String(branch.branchId) === String(branchId))
    ) {
      return {
        code: 'branch_not_allowed',
        reason: 'La promoción no aplica en esta sucursal.',
      };
    }
    if (promotion.scope !== 'combo' && selection.quantity !== 1) {
      return {
        code: 'invalid_selection_quantity',
        reason: 'Solo los combos permiten seleccionar varios usos a la vez.',
      };
    }
    const availableStock =
      promotion.stock == null
        ? null
        : Number(promotion.stock) + Number(usage?.ownQuantity ?? 0);
    if (availableStock != null && availableStock < selection.quantity) {
      return {
        code: 'out_of_stock',
        reason: 'La promoción no tiene stock suficiente.',
      };
    }
    if (
      promotion.useLimit != null &&
      Number(usage?.totalQuantity ?? 0) + selection.quantity >
        Number(promotion.useLimit)
    )
      return {
        code: 'use_limit',
        reason: 'La promoción alcanzó su límite de usos.',
      };
    if (
      promotion.perCustomerLimit != null &&
      Number(usage?.customerQuantity ?? 0) + selection.quantity >
        Number(promotion.perCustomerLimit)
    )
      return {
        code: 'customer_limit',
        reason: 'Ya alcanzaste el límite de esta promoción.',
      };
    if (subtotal < Number(promotion.minPurchase ?? 0)) {
      return {
        code: 'minimum_purchase',
        reason: 'El pedido no alcanza la compra mínima.',
      };
    }
    if (!this.matchesSchedule(promotion, now)) {
      return {
        code: 'outside_schedule',
        reason: 'La promoción no está disponible en este horario.',
      };
    }
    if (!this.matchesConditions(conditions, items, input)) {
      return {
        code: 'conditions_not_met',
        reason: 'El pedido no cumple las condiciones.',
      };
    }
    if (promotion.type === 'free_delivery') {
      const location = this.matchesDeliveryLocation(promotion, input, business);
      if (!location) {
        return {
          code: 'delivery_area',
          reason: 'El envío gratis no aplica en esta zona.',
        };
      }
    }
    const eligibleIds = new Set(
      products.map((product) => String(product.productId)),
    );
    let targetItems = items;
    if (promotion.scope === 'product' || promotion.scope === 'combo') {
      targetItems = items.filter((item) => eligibleIds.has(item.productId));
      if (!targetItems.length) {
        return {
          code: 'products_not_eligible',
          reason: 'La promoción no aplica a estos productos.',
        };
      }
    } else if (promotion.scope === 'category') {
      const categories = this.conditionValues(conditions, 'category_ids');
      targetItems = items.filter(
        (item) =>
          item.categoryId && categories.includes(String(item.categoryId)),
      );
      if (!targetItems.length) {
        return {
          code: 'category_not_eligible',
          reason: 'La promoción no aplica a esta categoría.',
        };
      }
    }
    let base = this.money(
      targetItems.reduce((sum, item) => sum + item.price * item.quantity, 0),
    );
    if (promotion.scope === 'combo') {
      for (const product of products) {
        const item = items.find(
          (current) => current.productId === String(product.productId),
        );
        const required = Number(product.quantity) * selection.quantity;
        if (!item || item.quantity < required) {
          return {
            code: 'combo_incomplete',
            reason: 'El pedido no contiene el combo completo.',
          };
        }
      }
      base = this.money(
        products.reduce((sum, product) => {
          const item = items.find(
            (current) => current.productId === String(product.productId),
          )!;
          return (
            sum + item.price * Number(product.quantity) * selection.quantity
          );
        }, 0),
      );
    }
    let productDiscount = 0;
    let deliveryDiscount = 0;
    if (promotion.type === 'free_delivery') {
      deliveryDiscount = this.money(Number(input.deliveryFee ?? 0));
    } else if (promotion.discountMethod === 'percentage') {
      productDiscount = base * (Number(promotion.discountPercent) / 100);
    } else if (promotion.discountMethod === 'fixed') {
      productDiscount = Number(promotion.discountAmount) * selection.quantity;
    } else if (promotion.discountMethod === 'fixed_price') {
      const pricedUnits =
        promotion.scope === 'product'
          ? targetItems.reduce((sum, item) => sum + item.quantity, 0)
          : selection.quantity;
      productDiscount = base - Number(promotion.promotionalPrice) * pricedUnits;
    }
    if (promotion.maxDiscount != null) {
      productDiscount = Math.min(
        productDiscount,
        Number(promotion.maxDiscount),
      );
    }
    productDiscount = this.money(Math.max(0, Math.min(base, productDiscount)));
    deliveryDiscount = this.money(
      Math.max(0, Math.min(Number(input.deliveryFee ?? 0), deliveryDiscount)),
    );
    return {
      promotion,
      promotionId: promotion.id,
      type: promotion.type,
      name: promotion.name,
      quantity: selection.quantity,
      productDiscount,
      deliveryDiscount,
      totalBenefit: this.money(productDiscount + deliveryDiscount),
      reason: promotion.name,
      isStackable: Boolean(promotion.isStackable),
      allowWithFreeDelivery: Boolean(promotion.allowWithFreeDelivery),
      productIds:
        promotion.type === 'free_delivery'
          ? []
          : targetItems.map((item) => item.productId),
    };
  }

  private async hydrateItems(
    manager: EntityManager,
    businessId: string,
    requested: PromotionQuoteItem[],
    lock: boolean,
  ): Promise<Array<Required<PromotionQuoteItem>>> {
    if (
      !Array.isArray(requested) ||
      !requested.length ||
      requested.length > 100
    ) {
      throw new BadRequestException('El pedido requiere productos válidos.');
    }
    const normalized = requested.map((item) => ({
      productId: this.requiredUuid(item.productId, 'productId'),
      quantity: this.positiveQuantity(item.quantity),
    }));
    const ids = [...new Set(normalized.map((item) => item.productId))];
    const inventoryAvailability = lock
      ? ''
      : ` AND inventory.availability <> 'unavailable'`;
    const legacyAvailability = lock ? '' : ` AND product."isAvailable" = true`;
    const rows: Array<Record<string, any>> = await manager.query(
      `SELECT inventory.id::text AS id,
              inventory.price::float8 AS price,
              COALESCE(NULLIF(product."commercialName", ''), product.name) AS name,
              product."categoryId"::text AS "categoryId"
       FROM business_inventory_items inventory
       INNER JOIN global_products product ON product.id = inventory."globalProductId"
       WHERE inventory.id = ANY($1::uuid[])
         AND inventory."businessId" = $2::uuid
         AND inventory."isActive" = true
         ${inventoryAvailability}
         AND product."isActive" = true
         AND product.status = 'approved'
       UNION ALL
       SELECT product.id::text AS id,
              product.price::float8 AS price,
              product.name,
              product."categoryId"::text AS "categoryId"
       FROM products product
       WHERE product.id = ANY($1::uuid[])
         AND product."businessId" = $2::uuid
         AND product."isActive" = true
         ${legacyAvailability}`,
      [ids, businessId],
    );
    const byId = new Map(rows.map((row) => [String(row.id), row]));
    if (ids.some((id) => !byId.has(id))) {
      throw new ConflictException(
        'Uno de los productos ya no está disponible.',
      );
    }
    return normalized.map((item) => {
      const row = byId.get(item.productId)!;
      return {
        productId: item.productId,
        quantity: item.quantity,
        productName: String(row.name),
        price: this.money(Number(row.price)),
        categoryId: row.categoryId ? String(row.categoryId) : null,
      };
    });
  }

  private async loadPromotions(
    manager: EntityManager,
    ids: string[],
    businessId: string,
    lock: boolean,
  ): Promise<PromotionRow[]> {
    if (!ids.length) return [];
    const normalized = ids.map((id) => this.requiredUuid(id, 'promotionId'));
    return manager.query(
      `SELECT promotion.*
       FROM promotions promotion
       WHERE promotion.id = ANY($1::uuid[])
         AND promotion."businessId" = $2::uuid${lock ? ' FOR UPDATE' : ''}`,
      [normalized, businessId],
    );
  }

  private async loadAutoPromotions(
    manager: EntityManager,
    businessId: string,
    lock: boolean,
  ): Promise<PromotionRow[]> {
    return manager.query(
      `SELECT promotion.*
       FROM promotions promotion
       WHERE promotion."businessId" = $1::uuid
         AND promotion.status = 'active'
         AND promotion."autoApply" = true
         AND promotion.type <> 'popular_combo'
         AND promotion."startsAt" <= NOW()
         AND promotion."endsAt" > NOW()
       ORDER BY promotion."isFeatured" DESC, promotion."popularityScore" DESC
       LIMIT 100${lock ? ' FOR UPDATE' : ''}`,
      [businessId],
    );
  }

  private promotionProducts(
    manager: EntityManager,
    ids: string[],
  ): Promise<Array<Record<string, unknown>>> {
    if (!ids.length) return Promise.resolve([]);
    return manager.query<Array<Record<string, unknown>>>(
      `SELECT "promotionId"::text AS "promotionId",
              "productId"::text AS "productId", quantity::float8 AS quantity, role
       FROM promotion_products WHERE "promotionId" = ANY($1::uuid[])`,
      [ids],
    );
  }

  private promotionBranches(
    manager: EntityManager,
    ids: string[],
  ): Promise<Array<Record<string, unknown>>> {
    if (!ids.length) return Promise.resolve([]);
    return manager.query<Array<Record<string, unknown>>>(
      `SELECT "promotionId"::text AS "promotionId", "branchId"::text AS "branchId"
       FROM promotion_branches WHERE "promotionId" = ANY($1::uuid[])`,
      [ids],
    );
  }

  private promotionConditions(
    manager: EntityManager,
    ids: string[],
  ): Promise<Array<Record<string, unknown>>> {
    if (!ids.length) return Promise.resolve([]);
    return manager.query<Array<Record<string, unknown>>>(
      `SELECT "promotionId"::text AS "promotionId", "conditionKey", operator, value
       FROM promotion_conditions WHERE "promotionId" = ANY($1::uuid[])`,
      [ids],
    );
  }

  private promotionUsages(
    manager: EntityManager,
    ids: string[],
    userId: string,
    orderId?: string,
  ): Promise<Array<Record<string, unknown>>> {
    if (!ids.length) return Promise.resolve([]);
    return manager.query<Array<Record<string, unknown>>>(
      `SELECT "promotionId"::text AS "promotionId",
              COALESCE(SUM(quantity) FILTER (
                WHERE status IN ('reserved', 'redeemed')
                  AND ($3::varchar IS NULL OR "orderId" <> $3)
              ), 0)::int AS "totalQuantity",
              COALESCE(SUM(quantity) FILTER (
                WHERE "userId" = $2
                  AND status IN ('reserved', 'redeemed')
                  AND ($3::varchar IS NULL OR "orderId" <> $3)
              ), 0)::int AS "customerQuantity",
              COALESCE(SUM(quantity) FILTER (
                WHERE $3::varchar IS NOT NULL AND "orderId" = $3
                  AND status IN ('reserved', 'redeemed')
              ), 0)::int AS "ownQuantity"
       FROM promotion_usages
       WHERE "promotionId" = ANY($1::uuid[])
       GROUP BY "promotionId"`,
      [ids, userId, orderId ?? null],
    );
  }

  private matchesSchedule(promotion: PromotionRow, now: Date) {
    const clock = this.localScheduleClock(now);
    const days = Array.isArray(promotion.daysOfWeek)
      ? promotion.daysOfWeek.map(Number)
      : [0, 1, 2, 3, 4, 5, 6];
    if (!promotion.dailyStartTime || !promotion.dailyEndTime) {
      return days.includes(clock.weekday);
    }
    const start = String(promotion.dailyStartTime);
    const end = String(promotion.dailyEndTime);
    if (start < end) {
      return (
        days.includes(clock.weekday) && clock.time >= start && clock.time < end
      );
    }
    if (start > end) {
      if (clock.time >= start) return days.includes(clock.weekday);
      if (clock.time < end) {
        return days.includes((clock.weekday + 6) % 7);
      }
    }
    return false;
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

  private matchesConditions(
    conditions: Array<Record<string, any>>,
    items: Required<PromotionQuoteItem>[],
    input: PromotionQuoteInput,
  ) {
    for (const condition of conditions) {
      const key = String(condition.conditionKey);
      const operator = String(condition.operator || 'eq');
      if (key === 'category_ids') continue;
      if (key === 'minimum_quantity') {
        const actual = items.reduce((sum, item) => sum + item.quantity, 0);
        if (!this.compare(actual, Number(condition.value), operator))
          return false;
      } else if (key === 'delivery_zone') {
        const zones = Array.isArray(condition.value)
          ? condition.value
          : [condition.value];
        if (
          !zones
            .map((zone) => this.normalizeText(zone))
            .includes(this.normalizeText(input.deliveryZone))
        ) {
          return false;
        }
      } else if (key === 'fulfillment_method') {
        if (
          !this.compare(
            String(input.fulfillmentMethod ?? ''),
            String(condition.value),
            operator,
          )
        ) {
          return false;
        }
      } else {
        return false;
      }
    }
    return true;
  }

  private matchesDeliveryLocation(
    promotion: PromotionRow,
    input: PromotionQuoteInput,
    business: Record<string, any>,
  ) {
    const zones = Array.isArray(promotion.deliveryZones)
      ? promotion.deliveryZones.map((zone) => this.normalizeText(zone))
      : [];
    if (zones.length && !zones.includes(this.normalizeText(input.deliveryZone)))
      return false;
    if (promotion.deliveryRadiusKm != null) {
      const coordinates = [
        Number(input.latitude),
        Number(input.longitude),
        Number(business.latitude),
        Number(business.longitude),
      ];
      if (!coordinates.every(Number.isFinite)) return false;
      if (
        this.distanceKm(...(coordinates as [number, number, number, number])) >
        Number(promotion.deliveryRadiusKm)
      ) {
        return false;
      }
    }
    return true;
  }

  private selections(input: PromotionQuoteInput): PromotionSelection[] {
    const source =
      input.promotionSelections !== undefined
        ? input.promotionSelections
        : (input.promotionIds?.map((promotionId) => ({
            promotionId,
            quantity: 1,
          })) ?? []);
    const result = source.map((selection) => ({
      promotionId: this.requiredUuid(selection.promotionId, 'promotionId'),
      quantity: this.selectionQuantity(selection.quantity ?? 1),
    }));
    if (
      new Set(result.map((selection) => selection.promotionId)).size !==
      result.length
    ) {
      throw new BadRequestException('No repitas promociones.');
    }
    return result;
  }

  private conditionValues(
    conditions: Array<Record<string, unknown>>,
    key: string,
  ) {
    const values: unknown[] = [];
    for (const condition of conditions) {
      if (this.text(condition.conditionKey) !== key) continue;
      if (Array.isArray(condition.value)) {
        const conditionValues: unknown[] = condition.value;
        for (const value of conditionValues) values.push(value);
      } else {
        values.push(condition.value);
      }
    }
    return values.map((value) => this.text(value)).filter(Boolean);
  }

  private group(rows: Array<Record<string, any>>, key: string) {
    const result = new Map<string, Array<Record<string, any>>>();
    for (const row of rows) {
      const id = String(row[key]);
      const values = result.get(id) ?? [];
      values.push(row);
      result.set(id, values);
    }
    return result;
  }

  private rejection(promotionId: string, code: string, reason: string) {
    return { promotionId, code, reason };
  }

  private compare(
    left: string | number,
    right: string | number,
    operator: string,
  ) {
    if (operator === 'gte') return Number(left) >= Number(right);
    if (operator === 'lte') return Number(left) <= Number(right);
    if (operator === 'gt') return Number(left) > Number(right);
    if (operator === 'lt') return Number(left) < Number(right);
    if (operator === 'neq') return left !== right;
    return left === right;
  }

  private normalizeText(value: unknown) {
    return this.text(value)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLowerCase();
  }

  private distanceKm(lat1: number, lon1: number, lat2: number, lon2: number) {
    const radians = (degree: number) => (degree * Math.PI) / 180;
    const dLat = radians(lat2 - lat1);
    const dLon = radians(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(radians(lat1)) *
        Math.cos(radians(lat2)) *
        Math.sin(dLon / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  private requiredUuid(value: unknown, field: string) {
    const text = this.text(value).trim();
    if (!this.uuid.test(text))
      throw new BadRequestException(`${field} no es válido.`);
    return text;
  }

  private text(value: unknown) {
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      typeof value === 'bigint'
    ) {
      return String(value);
    }
    return '';
  }

  private positiveQuantity(value: unknown) {
    const quantity = Number(value);
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 10_000) {
      throw new BadRequestException('La cantidad no es válida.');
    }
    return quantity;
  }

  private selectionQuantity(value: unknown) {
    const quantity = this.positiveQuantity(value);
    if (!Number.isInteger(quantity)) {
      throw new BadRequestException('La cantidad de usos debe ser entera.');
    }
    return quantity;
  }

  private nonNegative(value: unknown, field: string) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) {
      throw new BadRequestException(`${field} no es válido.`);
    }
    return number;
  }

  private money(value: number) {
    return Number(value.toFixed(2));
  }
}
