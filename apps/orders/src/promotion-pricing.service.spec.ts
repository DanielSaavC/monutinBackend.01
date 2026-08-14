import { EntityManager } from 'typeorm';
import {
  AppliedPromotion,
  PromotionPricingService,
  PromotionQuoteInput,
  PromotionQuoteItem,
  PromotionSelection,
} from './promotion-pricing.service';

type PromotionFixture = {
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

type ValidationContext = {
  promotion: PromotionFixture;
  selection: PromotionSelection;
  items: Required<PromotionQuoteItem>[];
  subtotal: number;
  input: PromotionQuoteInput;
  business: Record<string, unknown>;
  products: Array<Record<string, unknown>>;
  branches: Array<Record<string, unknown>>;
  conditions: Array<Record<string, unknown>>;
  usage: Record<string, unknown>;
};

type Rejection = { code: string; reason: string };
type ValidationResult = AppliedPromotion | Rejection;
type PricingInternals = {
  validatePromotion(context: ValidationContext): ValidationResult;
  matchesSchedule(promotion: PromotionFixture, now: Date): boolean;
};

describe('PromotionPricingService', () => {
  const businessId = '11111111-1111-4111-8111-111111111111';
  const productId = '22222222-2222-4222-8222-222222222222';
  const secondProductId = '33333333-3333-4333-8333-333333333333';
  const service = new PromotionPricingService();
  const internals = service as unknown as PricingInternals;
  const now = Date.now();

  const promotion = (
    patch: Partial<PromotionFixture> = {},
  ): PromotionFixture => ({
    id: '44444444-4444-4444-8444-444444444444',
    businessId,
    type: 'discount',
    status: 'active',
    scope: 'product',
    name: '20% menos',
    discountMethod: 'percentage',
    discountPercent: 20,
    discountAmount: null,
    promotionalPrice: null,
    minPurchase: 0,
    maxDiscount: null,
    stock: 10,
    useLimit: 100,
    perCustomerLimit: 5,
    deliveryRadiusKm: null,
    deliveryZones: [],
    daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
    dailyStartTime: null,
    dailyEndTime: null,
    startsAt: new Date(now - 60_000),
    endsAt: new Date(now + 60_000),
    isStackable: true,
    allowWithFreeDelivery: true,
    ...patch,
  });
  const item = (id = productId, price = 50, quantity = 2) => ({
    productId: id,
    productName: 'Producto',
    price,
    quantity,
    categoryId: null,
  });
  const context = (
    promo: PromotionFixture,
    patch: Partial<ValidationContext> = {},
  ): ValidationContext => ({
    promotion: promo,
    selection: { promotionId: promo.id, quantity: 1 },
    items: [item()],
    subtotal: 100,
    input: { businessId, userId: 'user-1', items: [], deliveryFee: 0 },
    business: { latitude: -17.4, longitude: -66.1 },
    products: [{ promotionId: promo.id, productId, quantity: 1 }],
    branches: [{ promotionId: promo.id, branchId: businessId }],
    conditions: [],
    usage: { totalQuantity: 0, customerQuantity: 0, ownQuantity: 0 },
    ...patch,
  });

  it('calculates a product percentage from server item prices', () => {
    const result = applied(internals.validatePromotion(context(promotion())));

    expect(result.productDiscount).toBe(20);
    expect(result.totalBenefit).toBe(20);
    expect(result.productIds).toEqual([productId]);
  });

  it('enforces free-delivery zone, radius and minimum purchase', () => {
    const freeDelivery = promotion({
      type: 'free_delivery',
      scope: 'order',
      name: 'Envío gratis Centro',
      discountMethod: null,
      discountPercent: null,
      minPurchase: 80,
      deliveryZones: ['Centro'],
      deliveryRadiusKm: 5,
    });
    const valid = applied(
      internals.validatePromotion(
        context(freeDelivery, {
          input: {
            businessId,
            userId: 'user-1',
            items: [],
            deliveryFee: 12,
            deliveryZone: 'centro',
            latitude: -17.405,
            longitude: -66.1,
          },
        }),
      ),
    );
    const wrongZone = rejected(
      internals.validatePromotion(
        context(freeDelivery, {
          input: {
            businessId,
            userId: 'user-1',
            items: [],
            deliveryFee: 12,
            deliveryZone: 'Norte',
            latitude: -17.405,
            longitude: -66.1,
          },
        }),
      ),
    );

    expect(valid.deliveryDiscount).toBe(12);
    expect(wrongZone.code).toBe('delivery_area');
  });

  it('prices a complete combo and rejects an incomplete one', () => {
    const combo = promotion({
      type: 'popular_combo',
      scope: 'combo',
      name: 'Combo familiar',
      discountMethod: 'fixed_price',
      promotionalPrice: 50,
    });
    const products = [
      { promotionId: combo.id, productId, quantity: 2 },
      { promotionId: combo.id, productId: secondProductId, quantity: 1 },
    ];
    const complete = applied(
      internals.validatePromotion(
        context(combo, {
          items: [item(productId, 25, 2), item(secondProductId, 20, 1)],
          subtotal: 70,
          products,
        }),
      ),
    );
    const incomplete = rejected(
      internals.validatePromotion(
        context(combo, {
          items: [item(productId, 25, 1), item(secondProductId, 20, 1)],
          subtotal: 45,
          products,
        }),
      ),
    );

    expect(complete.productDiscount).toBe(20);
    expect(incomplete.code).toBe('combo_incomplete');
  });

  it('rejects a promotion that expires before confirmation', () => {
    const result = rejected(
      internals.validatePromotion(
        context(
          promotion({
            endsAt: new Date(now - 1),
          }),
        ),
      ),
    );

    expect(result.code).toBe('expired_or_inactive');
  });

  it('attributes the after-midnight portion to the previous business day', () => {
    const mondayOvernight = promotion({
      daysOfWeek: [1],
      dailyStartTime: '22:00:00',
      dailyEndTime: '02:00:00',
    });
    const tuesdayOvernight = promotion({
      daysOfWeek: [2],
      dailyStartTime: '22:00:00',
      dailyEndTime: '02:00:00',
    });

    expect(
      internals.matchesSchedule(
        mondayOvernight,
        new Date('2026-07-21T03:30:00.000Z'),
      ),
    ).toBe(true);
    expect(
      internals.matchesSchedule(
        mondayOvernight,
        new Date('2026-07-21T05:30:00.000Z'),
      ),
    ).toBe(true);
    expect(
      internals.matchesSchedule(
        tuesdayOvernight,
        new Date('2026-07-21T05:30:00.000Z'),
      ),
    ).toBe(false);
    expect(
      internals.matchesSchedule(
        mondayOvernight,
        new Date('2026-07-21T06:30:00.000Z'),
      ),
    ).toBe(false);
  });

  it('does not accumulate two non-stackable discounts', async () => {
    const secondPromotion = promotion({
      id: '55555555-5555-4555-8555-555555555555',
      name: 'Descuento fijo',
      discountMethod: 'fixed',
      discountPercent: null,
      discountAmount: 10,
      isStackable: false,
    });
    const firstPromotion = promotion({ isStackable: false });
    const query = jest.fn((sql: string): Promise<unknown[]> => {
      if (sql.includes('FROM business_inventory_items inventory')) {
        return Promise.resolve([
          { id: productId, price: 50, name: 'Producto', categoryId: null },
        ]);
      }
      if (sql.includes('FROM promotions promotion')) {
        return Promise.resolve([firstPromotion, secondPromotion]);
      }
      if (sql.includes('FROM promotion_products')) {
        return Promise.resolve([
          { promotionId: firstPromotion.id, productId, quantity: 1 },
          { promotionId: secondPromotion.id, productId, quantity: 1 },
        ]);
      }
      if (sql.includes('FROM promotion_branches')) {
        return Promise.resolve([
          { promotionId: firstPromotion.id, branchId: businessId },
          { promotionId: secondPromotion.id, branchId: businessId },
        ]);
      }
      if (sql.includes('FROM promotion_conditions')) return Promise.resolve([]);
      if (sql.includes('FROM promotion_usages')) return Promise.resolve([]);
      if (sql.includes('FROM businesses')) {
        return Promise.resolve([
          { id: businessId, latitude: -17.4, longitude: -66.1, zone: 'Centro' },
        ]);
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });

    const result = await service.calculate(
      { query } as unknown as EntityManager,
      {
        businessId,
        userId: 'user-1',
        items: [{ productId, quantity: 2 }],
        promotionIds: [firstPromotion.id, secondPromotion.id],
      },
      false,
    );

    expect(result.appliedPromotions).toHaveLength(1);
    expect(result.rejectedPromotions).toEqual([
      expect.objectContaining({ code: 'not_stackable' }),
    ]);
    expect(result.valid).toBe(false);
  });
});

function applied(result: ValidationResult): AppliedPromotion {
  if ('code' in result) throw new Error(`Expected promotion: ${result.code}`);
  return result;
}

function rejected(result: ValidationResult): Rejection {
  if (!('code' in result)) {
    throw new Error(`Expected rejection: ${result.promotionId}`);
  }
  return result;
}
