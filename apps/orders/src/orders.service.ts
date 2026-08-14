import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomInt, randomUUID } from 'crypto';
import { EntityManager, Repository } from 'typeorm';
import {
  BusinessPaymentRecord,
  BusinessPaymentRecordType,
  DeliveryOffer,
  DeliveryOfferStatus,
  Order,
  OrderEvent,
  OrderItem,
  OrderStatus,
  OrderWorkflowStatus,
  PaymentMethod,
  PaymentStatus,
} from './entities/order.entity';
import { HamuiFinanceService } from './hamui-finance.service';
import {
  PromotionCalculation,
  PromotionPricingService,
  PromotionQuoteInput,
  PromotionQuoteItem,
} from './promotion-pricing.service';

export interface DeliveryCoverage {
  deliveryId: string;
  zone?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  initialRadiusKm?: number;
  expandedRadiusKm?: number;
  expansionDelayMinutes?: number;
}

interface RequestedOrderItem extends PromotionQuoteItem {
  notes?: string | null;
}

export interface CreateOrderInput extends Omit<PromotionQuoteInput, 'items'> {
  items: RequestedOrderItem[];
  userPhone?: string | null;
  userName?: string | null;
  deliveryAddress?: string | null;
  userLatitude?: number | null;
  userLongitude?: number | null;
  userZone?: string | null;
  notes?: string | null;
  paymentMethod?: PaymentMethod | null;
}

interface QuotationOrderItemInput {
  productName: string;
  price: number;
  quantity: number;
  notes?: string | null;
}

export interface CreateQuotationOrderInput {
  quotationRequestId: string;
  quotationOfferId: string;
  userId: string;
  businessId: string;
  businessName?: string | null;
  businessAddress?: string | null;
  businessZone?: string | null;
  businessLatitude?: number | null;
  businessLongitude?: number | null;
  userLatitude?: number | null;
  userLongitude?: number | null;
  deliveryAddress?: string | null;
  fulfillmentMethod?: 'pickup' | 'delivery' | null;
  subtotal: number;
  preparationMinutes?: number | null;
  items: QuotationOrderItemInput[];
}

interface CatalogBusinessRow {
  id: string;
  name: string;
  address: string;
  zone: string;
  latitude: number | string;
  longitude: number | string;
}

interface CatalogProductRow {
  id: string;
  price: number | string;
  stock: number | string | null;
  name: string;
  source: 'business_inventory' | 'legacy_product';
}

export interface DeliveryAssignmentInput {
  deliveryId: string;
  deliveryName?: string | null;
  deliveryPhotoPath?: string | null;
  deliveryCompanyId?: string | null;
  deliveryCompanyName?: string | null;
  deliveryVehicleType?: string | null;
  deliveryVehiclePlate?: string | null;
}

@Injectable()
export class OrdersService {
  constructor(
    @InjectRepository(Order)
    private orderRepository: Repository<Order>,
    @InjectRepository(DeliveryOffer)
    private offerRepository: Repository<DeliveryOffer>,
    @InjectRepository(BusinessPaymentRecord)
    private paymentRecordRepository: Repository<BusinessPaymentRecord>,
    @InjectRepository(OrderEvent)
    private eventRepository: Repository<OrderEvent>,
    private readonly financeService: HamuiFinanceService,
    private readonly promotionPricing: PromotionPricingService = new PromotionPricingService(),
  ) {}

  async quotePromotions(
    input: PromotionQuoteInput,
  ): Promise<PromotionCalculation> {
    return this.promotionPricing.quote(this.orderRepository.manager, input);
  }

  async createOrder(orderData: CreateOrderInput): Promise<Order> {
    if (!String(orderData.userId ?? '').trim()) {
      throw new BadRequestException('El pedido requiere un usuario válido.');
    }
    if (!String(orderData.businessId ?? '').trim()) {
      throw new BadRequestException('El pedido requiere un negocio válido.');
    }
    if (!Array.isArray(orderData.items) || orderData.items.length === 0) {
      throw new BadRequestException('El pedido debe contener productos.');
    }
    return this.orderRepository.manager.transaction(async (manager) => {
      const resolved = await this.resolveAndReserveCatalogItems(
        manager,
        String(orderData.businessId),
        orderData.items,
      );
      const orderId = randomUUID();
      const calculation = await this.promotionPricing.calculate(
        manager,
        {
          businessId: resolved.business.id,
          branchId: orderData.branchId ?? resolved.business.id,
          userId: String(orderData.userId).trim(),
          orderId,
          items: resolved.items,
          ...(Object.prototype.hasOwnProperty.call(orderData, 'promotionIds')
            ? { promotionIds: orderData.promotionIds }
            : {}),
          ...(Object.prototype.hasOwnProperty.call(
            orderData,
            'promotionSelections',
          )
            ? { promotionSelections: orderData.promotionSelections }
            : {}),
          deliveryFee: Number(orderData.deliveryFee ?? 0),
          latitude: orderData.latitude ?? orderData.userLatitude,
          longitude: orderData.longitude ?? orderData.userLongitude,
          deliveryZone: orderData.deliveryZone ?? orderData.userZone,
          fulfillmentMethod: orderData.fulfillmentMethod,
        },
        true,
      );
      if (!calculation.valid) {
        throw new BadRequestException({
          message: 'Una o más promociones ya no son válidas.',
          rejectedPromotions: calculation.rejectedPromotions,
        });
      }
      const orders = manager.getRepository(Order);
      const order = Object.assign(new Order(), {
        id: orderId,
        items: resolved.items.map((item) =>
          Object.assign(new OrderItem(), item),
        ),
        fulfillmentMethod:
          orderData.fulfillmentMethod === 'pickup' ? 'pickup' : 'delivery',
        userPhone: orderData.userPhone?.trim() || null,
        userName: orderData.userName?.trim() || null,
        deliveryAddress: orderData.deliveryAddress?.trim() || null,
        latitude: orderData.latitude ?? orderData.userLatitude ?? null,
        longitude: orderData.longitude ?? orderData.userLongitude ?? null,
        userLatitude: orderData.userLatitude ?? orderData.latitude ?? null,
        userLongitude: orderData.userLongitude ?? orderData.longitude ?? null,
        notes: orderData.notes?.trim() || null,
        paymentMethod: orderData.paymentMethod ?? null,
        stockReservedAt: new Date(),
        stockReleasedAt: null,
        subtotal: calculation.subtotal,
        discount: calculation.productDiscount,
        deliveryFeeOriginal: calculation.deliveryFeeOriginal,
        deliveryDiscount: calculation.deliveryDiscount,
        deliveryFee: calculation.deliveryFeeFinal,
        total: calculation.total,
        requestedPromotions: calculation.requestedPromotions,
        appliedPromotionIds: calculation.appliedPromotions.map(
          (promotion) => promotion.promotionId,
        ),
        promotionSnapshot: calculation.appliedPromotions.map(
          (promotion): Record<string, unknown> => ({ ...promotion }),
        ),
        promotionReason:
          calculation.appliedPromotions
            .map((promotion) => promotion.reason)
            .join(', ') || null,
        promotionValidatedAt: calculation.validatedAt,
        deliveryZone: orderData.deliveryZone ?? orderData.userZone ?? null,
        userId: String(orderData.userId).trim(),
        businessId: resolved.business.id,
        businessName: resolved.business.name,
        businessAddress: resolved.business.address,
        businessZone: resolved.business.zone,
        businessLatitude: Number(resolved.business.latitude),
        businessLongitude: Number(resolved.business.longitude),
        status: OrderStatus.PENDING,
        workflowStatus: OrderWorkflowStatus.PENDING_BUSINESS_CONFIRMATION,
        preparationStage: 'pending',
        verificationStatus: 'waitingBusinessConfirmation',
        trackingStage: 'waitingBusinessConfirmation',
        deliveryPickupQrToken: randomUUID(),
        userDeliveryQrToken: randomUUID(),
        deliveryCode: randomInt(100000, 1000000).toString(),
      });
      const saved = await orders.save(order);
      await this.promotionPricing.reserve(
        manager,
        saved.id,
        saved.userId,
        calculation,
      );
      await manager.getRepository(OrderEvent).save({
        orderId: saved.id,
        businessId: saved.businessId,
        actionType: 'ORDER_CREATED',
        workflowStatus: saved.workflowStatus,
        userId: saved.userId,
        metadata: {
          userId: saved.userId,
          source: 'catalog_checkout',
          promotionIds: saved.appliedPromotionIds,
          productDiscount: saved.discount,
          deliveryDiscount: saved.deliveryDiscount,
        },
      });
      return saved;
    });
  }

  private async resolveAndReserveCatalogItems(
    manager: EntityManager,
    businessId: string,
    requestedItems: RequestedOrderItem[],
  ): Promise<{
    business: CatalogBusinessRow;
    items: Array<{
      productId: string;
      productName: string;
      price: number;
      quantity: number;
      notes: string | null;
    }>;
  }> {
    const uuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!uuid.test(businessId)) {
      throw new BadRequestException('El negocio no es válido.');
    }
    const normalized = requestedItems.map((item) => ({
      productId: String(item.productId ?? '').trim(),
      quantity: Number(item.quantity),
      notes:
        String(item.notes ?? '')
          .trim()
          .slice(0, 2000) || null,
    }));
    if (
      normalized.some(
        (item) =>
          !uuid.test(item.productId) ||
          !Number.isInteger(item.quantity) ||
          item.quantity <= 0 ||
          item.quantity > 10_000,
      )
    ) {
      throw new BadRequestException(
        'Los productos y cantidades del pedido no son válidos.',
      );
    }
    const businesses = await manager.query<CatalogBusinessRow[]>(
      `SELECT id, name, address, zone, latitude, longitude
       FROM businesses
       WHERE id = $1::uuid AND "isActive" = true AND "isApproved" = true
       FOR SHARE`,
      [businessId],
    );
    const business = businesses[0];
    if (!business) {
      throw new BadRequestException('El negocio ya no está disponible.');
    }
    const productIds = [...new Set(normalized.map((item) => item.productId))];
    const inventory = await manager.query<CatalogProductRow[]>(
      `SELECT inventory.id::text AS id,
              inventory.price::float8 AS price,
              inventory.stock::float8 AS stock,
              inventory.availability AS availability,
              COALESCE(NULLIF(product."commercialName", ''), product.name) AS name,
              'business_inventory' AS source
       FROM business_inventory_items inventory
       INNER JOIN global_products product
         ON product.id = inventory."globalProductId"
       WHERE inventory.id = ANY($1::uuid[])
         AND inventory."businessId" = $2::uuid
         AND inventory."isActive" = true
         AND inventory.availability <> 'unavailable'
         AND product."isActive" = true
         AND product.status = 'approved'
       FOR UPDATE OF inventory`,
      [productIds, businessId],
    );
    const legacy = await manager.query<CatalogProductRow[]>(
      `SELECT product.id::text AS id,
              product.price::float8 AS price,
              product.stock::float8 AS stock,
              product.name AS name,
              'legacy_product' AS source
       FROM products product
       WHERE product.id = ANY($1::uuid[])
         AND product."businessId" = $2::uuid
         AND product."isActive" = true
         AND product."isAvailable" = true
       FOR UPDATE OF product`,
      [productIds, businessId],
    );
    const products = new Map<string, CatalogProductRow>();
    for (const row of [...legacy, ...inventory]) products.set(row.id, row);
    const requestedQuantity = new Map<string, number>();
    for (const item of normalized) {
      requestedQuantity.set(
        item.productId,
        (requestedQuantity.get(item.productId) ?? 0) + item.quantity,
      );
    }
    for (const [productId, quantity] of requestedQuantity) {
      const product = products.get(productId);
      const price = Number(product?.price);
      if (!product || !Number.isFinite(price) || price <= 0) {
        throw new BadRequestException(
          'Uno de los productos ya no está disponible.',
        );
      }
      const stock = product.stock == null ? null : Number(product.stock);
      if (stock != null && (!Number.isFinite(stock) || stock < quantity)) {
        throw new BadRequestException(
          'No hay stock suficiente para uno de los productos.',
        );
      }
      if (stock == null) continue;
      if (product.source === 'business_inventory') {
        await manager.query(
          `UPDATE business_inventory_items
           SET stock = GREATEST(stock - $2, 0),
               availability = CASE
                 WHEN stock - $2 <= 0 THEN 'unavailable'
                 ELSE availability
               END,
               "updatedAt" = NOW()
           WHERE id = $1::uuid`,
          [productId, quantity],
        );
      } else {
        await manager.query(
          `UPDATE products
           SET stock = GREATEST(stock - $2, 0),
               "isAvailable" = (stock - $2 > 0),
               "updatedAt" = NOW()
           WHERE id = $1::uuid`,
          [productId, quantity],
        );
      }
    }
    return {
      business,
      items: normalized.map((item) => {
        const product = products.get(item.productId)!;
        return {
          productId: item.productId,
          productName: String(product.name).slice(0, 180),
          price: Number(product.price),
          quantity: item.quantity,
          notes: item.notes,
        };
      }),
    };
  }

  private async releaseReservedStock(id: string, reason: string) {
    await this.orderRepository.manager.transaction(async (manager) => {
      const orders = manager.getRepository(Order);
      const order = await orders
        .createQueryBuilder('order')
        .setLock('pessimistic_write')
        .where('order.id = :id', { id })
        .getOne();
      if (
        !order?.stockReservedAt ||
        order.stockReleasedAt ||
        order.status !== OrderStatus.CANCELLED
      ) {
        return;
      }
      const items = await manager
        .getRepository(OrderItem)
        .createQueryBuilder('item')
        .innerJoin('item.order', 'order')
        .where('order.id = :id', { id })
        .getMany();
      const quantities = new Map<string, number>();
      for (const item of items) {
        if (!item.productId) continue;
        quantities.set(
          item.productId,
          (quantities.get(item.productId) ?? 0) + Number(item.quantity),
        );
      }
      const productIds = [...quantities.keys()];
      if (productIds.length) {
        const inventory: Array<{ id: string }> = await manager.query(
          `SELECT id::text AS id
           FROM business_inventory_items
           WHERE id = ANY($1::uuid[]) AND "businessId" = $2::uuid
           FOR UPDATE`,
          [productIds, order.businessId],
        );
        const inventoryIds = new Set(inventory.map((row) => row.id));
        const legacyIds = productIds.filter((productId) => {
          return !inventoryIds.has(productId);
        });
        const legacy: Array<{ id: string }> = legacyIds.length
          ? await manager.query(
              `SELECT id::text AS id
               FROM products
               WHERE id = ANY($1::uuid[]) AND "businessId" = $2::uuid
               FOR UPDATE`,
              [legacyIds, order.businessId],
            )
          : [];
        const knownLegacyIds = new Set(legacy.map((row) => row.id));
        for (const [productId, quantity] of quantities) {
          if (inventoryIds.has(productId)) {
            await manager.query(
              `UPDATE business_inventory_items
               SET availability = CASE
                     WHEN availability = 'unavailable' AND stock <= 0
                       THEN 'available'
                     ELSE availability
                   END,
                   stock = stock + $2,
                   "updatedAt" = NOW()
               WHERE id = $1::uuid AND stock IS NOT NULL`,
              [productId, quantity],
            );
          } else if (knownLegacyIds.has(productId)) {
            await manager.query(
              `UPDATE products
               SET "isAvailable" = CASE
                     WHEN stock <= 0 THEN true
                     ELSE "isAvailable"
                   END,
                   stock = stock + $2,
                   "updatedAt" = NOW()
               WHERE id = $1::uuid AND stock IS NOT NULL`,
              [productId, quantity],
            );
          }
        }
      }
      if (
        Array.isArray(order.appliedPromotionIds) &&
        order.appliedPromotionIds.length > 0
      ) {
        await this.promotionPricing.release(manager, order.id);
      }
      order.stockReleasedAt = new Date();
      await orders.save(order);
      await manager.getRepository(OrderEvent).save({
        orderId: order.id,
        businessId: order.businessId,
        actionType: 'STOCK_RELEASED',
        workflowStatus: order.workflowStatus,
        userId: order.userId,
        metadata: { reason, itemCount: quantities.size },
      });
    });
  }

  async createFromQuotation(input: CreateQuotationOrderInput): Promise<Order> {
    const quotationRequestId = String(input.quotationRequestId ?? '').trim();
    const quotationOfferId = String(input.quotationOfferId ?? '').trim();
    if (!quotationRequestId || !quotationOfferId) {
      throw new BadRequestException(
        'La cotizacion requiere referencias validas.',
      );
    }
    return this.orderRepository.manager.transaction(async (manager) => {
      const orders = manager.getRepository(Order);
      const existing = await orders.findOne({
        where: { quotationRequestId },
        relations: { items: true, deliveryOffers: true },
      });
      if (existing) return existing;
      if (
        !String(input.userId ?? '').trim() ||
        !String(input.businessId ?? '').trim()
      ) {
        throw new BadRequestException(
          'La cotizacion requiere usuario y negocio.',
        );
      }
      if (!Array.isArray(input.items) || input.items.length !== 1) {
        throw new BadRequestException(
          'La cotizacion requiere un producto confirmado.',
        );
      }
      const subtotal = Number(input.subtotal);
      const item = input.items[0];
      const expected = Number(item.price) * Number(item.quantity);
      if (
        !Number.isFinite(subtotal) ||
        subtotal <= 0 ||
        Number(expected.toFixed(2)) !== Number(subtotal.toFixed(2))
      ) {
        throw new BadRequestException('El total confirmado no es valido.');
      }
      const fulfillmentMethod =
        input.fulfillmentMethod === 'pickup' ? 'pickup' : 'delivery';
      const order = Object.assign(new Order(), {
        id: randomUUID(),
        quotationRequestId,
        quotationOfferId,
        userId: String(input.userId).trim(),
        businessId: String(input.businessId).trim(),
        businessName: input.businessName?.trim() || null,
        businessAddress: input.businessAddress?.trim() || null,
        businessZone: input.businessZone?.trim() || null,
        businessLatitude: input.businessLatitude ?? null,
        businessLongitude: input.businessLongitude ?? null,
        userLatitude: input.userLatitude ?? null,
        userLongitude: input.userLongitude ?? null,
        deliveryAddress: input.deliveryAddress?.trim() || null,
        fulfillmentMethod,
        subtotal,
        total: subtotal,
        deliveryFee: 0,
        preparationMinutes: input.preparationMinutes ?? null,
        status: OrderStatus.ACCEPTED,
        workflowStatus:
          fulfillmentMethod === 'pickup'
            ? OrderWorkflowStatus.BUSINESS_CONFIRMED
            : OrderWorkflowStatus.WAITING_DELIVERY_OFFERS,
        businessConfirmed: true,
        businessConfirmedAt: new Date(),
        preparationStage: 'pending',
        verificationStatus:
          fulfillmentMethod === 'pickup'
            ? 'waitingCustomerPickup'
            : 'waitingDeliveryPickup',
        trackingStage:
          fulfillmentMethod === 'pickup'
            ? 'waitingPreparation'
            : 'waitingOffer',
        deliveryPickupQrToken: randomUUID(),
        userDeliveryQrToken: randomUUID(),
        deliveryCode: randomInt(100000, 1000000).toString(),
        items: [
          Object.assign(new OrderItem(), {
            productId: null,
            sourceQuotationOfferId: quotationOfferId,
            productName: String(item.productName).slice(0, 180),
            price: Number(item.price),
            quantity: Number(item.quantity),
            notes: item.notes ? String(item.notes).slice(0, 2000) : null,
          }),
        ],
      });
      const saved = await orders.save(order);
      await manager.getRepository(OrderEvent).save({
        orderId: saved.id,
        businessId: saved.businessId,
        actionType: 'ORDER_CREATED_FROM_QUOTATION',
        workflowStatus: saved.workflowStatus,
        userId: saved.userId,
        metadata: { quotationRequestId, quotationOfferId, fulfillmentMethod },
      });
      return orders.findOneOrFail({
        where: { id: saved.id },
        relations: { items: true, deliveryOffers: true },
      });
    });
  }

  async confirmCustomerPickup(
    id: string,
    userId: string,
    credential: { token?: string; code?: string },
  ): Promise<Order | null> {
    const order = await this.findById(id);
    const validCredential = credential.token
      ? order?.userDeliveryQrToken === credential.token
      : Boolean(credential.code && order?.deliveryCode === credential.code);
    if (
      !order ||
      order.userId !== userId ||
      order.fulfillmentMethod !== 'pickup' ||
      order.preparationStage !== 'ready' ||
      !validCredential ||
      order.deliveredVerifiedAt
    ) {
      return null;
    }
    await this.orderRepository.update(id, {
      status: OrderStatus.DELIVERED,
      workflowStatus: OrderWorkflowStatus.COMPLETED,
      verificationStatus: 'closed',
      trackingStage: 'delivered',
      deliveredVerifiedAt: new Date(),
      completedByUserId: userId,
    });
    const saved = await this.findById(id);
    if (saved)
      await this.recordOrderEvent(saved, 'CUSTOMER_PICKUP_CONFIRMED', {
        userId,
      });
    return saved;
  }

  async findByUserId(userId: string): Promise<Order[]> {
    return this.orderRepository.find({
      where: { userId },
      relations: { items: true, deliveryOffers: true },
      order: { createdAt: 'DESC' },
    });
  }

  async findById(id: string): Promise<Order | null> {
    return this.orderRepository.findOne({
      where: { id },
      relations: { items: true, deliveryOffers: true },
    });
  }

  async updateStatus(id: string, status: OrderStatus): Promise<Order | null> {
    await this.orderRepository.update(id, {
      status,
      ...(status === OrderStatus.CANCELLED
        ? { workflowStatus: OrderWorkflowStatus.CANCELLED }
        : {}),
    });
    if (status === OrderStatus.CANCELLED) {
      await this.releaseReservedStock(id, 'order_cancelled');
    }
    const saved = await this.findById(id);
    if (saved && status === OrderStatus.CANCELLED) {
      if (saved.paymentStatus === PaymentStatus.CONFIRMED) {
        await this.financeService.holdOrderBalances(
          saved,
          saved.userId,
          'Saldo retenido por cancelación del pedido',
        );
      }
      await this.recordOrderEvent(saved, 'ORDER_CANCELLED', {
        userId: saved.userId,
      });
    }
    return saved;
  }

  async acceptByBusiness(id: string): Promise<Order | null> {
    return this.confirmByBusiness(id, {});
  }

  async confirmByBusiness(
    id: string,
    confirmation: {
      total?: number;
      preparationMinutes?: number;
      confirmedBy?: string;
      cashierId?: string;
      shiftId?: string;
      availabilityIssue?: string;
    },
  ): Promise<Order | null> {
    const result = await this.orderRepository.manager.transaction(
      async (manager) => {
        const orders = manager.getRepository(Order);
        const order = await orders
          .createQueryBuilder('order')
          .leftJoinAndSelect('order.items', 'item')
          .setLock('pessimistic_write')
          .where('order.id = :id', { id })
          .getOne();
        if (!order || order.status === OrderStatus.CANCELLED) return order;
        if (
          order.paymentMethod === PaymentMethod.TRANSFER &&
          order.paymentStatus !== PaymentStatus.CONFIRMED
        ) {
          return null;
        }
        const calculation = await this.revalidateOrderPromotions(
          manager,
          order,
          Number(order.deliveryFeeOriginal ?? order.deliveryFee ?? 0),
        );
        const confirmedTotal = Number(
          (calculation.subtotal - calculation.productDiscount).toFixed(2),
        );
        Object.assign(order, {
          status: OrderStatus.ACCEPTED,
          preparationStage: 'accepted',
          verificationStatus: order.deliveryId
            ? 'waitingDeliveryPickup'
            : 'waitingBusinessConfirmation',
          businessConfirmed: true,
          confirmedTotal,
          subtotal: calculation.subtotal,
          discount: calculation.productDiscount,
          deliveryFeeOriginal: calculation.deliveryFeeOriginal,
          deliveryDiscount: calculation.deliveryDiscount,
          deliveryFee: calculation.deliveryFeeFinal,
          total: Number(
            (calculation.total + Number(order.platformCommission ?? 0)).toFixed(
              2,
            ),
          ),
          appliedPromotionIds: calculation.appliedPromotions.map(
            (promotion) => promotion.promotionId,
          ),
          promotionSnapshot: calculation.appliedPromotions,
          promotionReason:
            calculation.appliedPromotions
              .map((promotion) => promotion.reason)
              .join(', ') || null,
          promotionValidatedAt: calculation.validatedAt,
          preparationMinutes: confirmation.preparationMinutes ?? null,
          businessConfirmedAt: new Date(),
          businessConfirmedBy: confirmation.confirmedBy ?? null,
          businessAvailabilityIssue: confirmation.availabilityIssue ?? null,
          workflowStatus: OrderWorkflowStatus.WAITING_DELIVERY_OFFERS,
          trackingStage: 'waitingOffer',
        });
        const saved = await orders.save(order);
        await this.promotionPricing.redeem(manager, id, calculation);
        return saved;
      },
    );
    if (!result) return result;
    const saved = await this.findById(id);
    if (saved) {
      await this.recordOrderEvent(saved, 'BUSINESS_CONFIRMED', {
        cashierId: confirmation.cashierId,
        shiftId: confirmation.shiftId,
        metadata: {
          total: saved.total,
          clientTotalIgnored: confirmation.total ?? null,
          promotionIds: saved.appliedPromotionIds,
          productDiscount: saved.discount,
          deliveryDiscount: saved.deliveryDiscount,
          preparationMinutes: confirmation.preparationMinutes,
          availabilityIssue: confirmation.availabilityIssue,
        },
      });
    }
    return saved;
  }

  private async revalidateOrderPromotions(
    manager: EntityManager,
    order: Order,
    deliveryFee: number,
  ) {
    const requestedPromotions = Array.isArray(order.requestedPromotions)
      ? order.requestedPromotions
      : [];
    if (requestedPromotions.length === 0) {
      const subtotal = Number(
        (order.items ?? [])
          .reduce(
            (sum, item) => sum + Number(item.price) * Number(item.quantity),
            0,
          )
          .toFixed(2),
      );
      const normalizedDeliveryFee = Number(Math.max(0, deliveryFee).toFixed(2));
      return {
        valid: true,
        requestedPromotions: [],
        appliedPromotions: [],
        rejectedPromotions: [],
        subtotal,
        productDiscount: 0,
        deliveryFeeOriginal: normalizedDeliveryFee,
        deliveryDiscount: 0,
        deliveryFeeFinal: normalizedDeliveryFee,
        total: Number((subtotal + normalizedDeliveryFee).toFixed(2)),
        validatedAt: new Date(),
      } satisfies PromotionCalculation;
    }
    const items = (order.items ?? []).map((item) => {
      if (!item.productId) {
        throw new ConflictException(
          'No se puede revalidar una promoción sin productos identificables.',
        );
      }
      return {
        productId: item.productId,
        productName: item.productName,
        price: item.price,
        quantity: item.quantity,
      };
    });
    const calculation = await this.promotionPricing.calculate(
      manager,
      {
        businessId: order.businessId,
        branchId: order.businessId,
        userId: order.userId,
        orderId: order.id,
        items,
        promotionSelections: requestedPromotions,
        deliveryFee,
        latitude: order.userLatitude,
        longitude: order.userLongitude,
        deliveryZone: order.deliveryZone,
        fulfillmentMethod: order.fulfillmentMethod,
      },
      true,
    );
    if (!calculation.valid) {
      throw new ConflictException({
        message: 'La promoción cambió o venció antes de confirmar el pedido.',
        rejectedPromotions: calculation.rejectedPromotions,
      });
    }
    return calculation;
  }

  async rejectByBusiness(
    id: string,
    rejection: {
      reason: string;
      rejectedBy?: string;
      cashierId?: string;
      shiftId?: string;
      saturated?: boolean;
      unavailableProducts?: string[];
    },
  ): Promise<Order | null> {
    const order = await this.findById(id);
    if (!order || order.businessConfirmed || order.pickupVerifiedAt)
      return null;
    if (order.paymentStatus === PaymentStatus.CONFIRMED) {
      await this.financeService.holdOrderBalances(
        order,
        rejection.cashierId ?? rejection.rejectedBy ?? 'business',
        'Saldo retenido por rechazo del negocio',
      );
    }
    await this.orderRepository.update(id, {
      status: OrderStatus.CANCELLED,
      workflowStatus: OrderWorkflowStatus.BUSINESS_REJECTED,
      businessRejectedAt: new Date(),
      businessRejectedBy: rejection.rejectedBy ?? rejection.cashierId ?? null,
      businessRejectionReason: rejection.reason,
      businessAvailabilityIssue: rejection.saturated
        ? 'Negocio saturado'
        : (rejection.unavailableProducts ?? []).join(', ') || null,
      verificationStatus: 'cancelled',
      paymentStatus:
        order.paymentStatus === PaymentStatus.CONFIRMED
          ? PaymentStatus.REFUND_PENDING
          : order.paymentStatus,
      trackingStage: 'waitingOffer',
    });
    await this.offerRepository.update(
      { orderId: id },
      { status: DeliveryOfferStatus.REJECTED },
    );
    await this.releaseReservedStock(id, 'business_rejected');
    const saved = await this.findById(id);
    if (saved) {
      await this.recordOrderEvent(saved, 'BUSINESS_REJECTED', {
        cashierId: rejection.cashierId,
        shiftId: rejection.shiftId,
        metadata: rejection,
      });
    }
    return saved;
  }

  async markPreparing(
    id: string,
    actor?: { cashierId?: string; shiftId?: string },
  ): Promise<Order | null> {
    const order = await this.findById(id);
    if (order?.preparationStage === 'preparing') return order;
    if (
      !order?.businessConfirmed ||
      (!order.deliveryId && order.fulfillmentMethod !== 'pickup')
    )
      return null;
    await this.orderRepository.update(id, {
      status: OrderStatus.ACCEPTED,
      preparationStage: 'preparing',
      verificationStatus: 'waitingDeliveryPickup',
      workflowStatus: OrderWorkflowStatus.PREPARING,
    });
    const saved = await this.findById(id);
    if (saved) await this.recordOrderEvent(saved, 'PREPARING', actor);
    return saved;
  }

  async markReady(
    id: string,
    actor?: { cashierId?: string; shiftId?: string },
  ): Promise<Order | null> {
    const order = await this.findById(id);
    if (
      order?.preparationStage === 'ready' &&
      order.workflowStatus === OrderWorkflowStatus.READY_FOR_PICKUP
    ) {
      return order;
    }
    if (
      !order?.businessConfirmed ||
      (!order.deliveryId && order.fulfillmentMethod !== 'pickup') ||
      order.preparationStage !== 'preparing'
    ) {
      return null;
    }
    await this.orderRepository.update(id, {
      status: OrderStatus.ACCEPTED,
      preparationStage: 'ready',
      verificationStatus: 'waitingDeliveryPickup',
      workflowStatus: OrderWorkflowStatus.READY_FOR_PICKUP,
    });
    const saved = await this.findById(id);
    if (saved) await this.recordOrderEvent(saved, 'READY_FOR_PICKUP', actor);
    return saved;
  }

  async findAvailableForDelivery(
    coverage?: DeliveryCoverage,
  ): Promise<Order[]> {
    const orders = await this.orderRepository
      .createQueryBuilder('order')
      .leftJoinAndSelect('order.items', 'items')
      .leftJoinAndSelect('order.deliveryOffers', 'deliveryOffers')
      .where('order.deliveryId IS NULL')
      .andWhere(
        "(order.fulfillmentMethod IS NULL OR order.fulfillmentMethod = 'delivery')",
      )
      .andWhere('order.businessConfirmed = :businessConfirmed', {
        businessConfirmed: true,
      })
      .andWhere('order.status IN (:...statuses)', {
        statuses: [OrderStatus.PENDING, OrderStatus.ACCEPTED],
      })
      .andWhere('order.workflowStatus IN (:...workflowStatuses)', {
        workflowStatuses: [
          OrderWorkflowStatus.BUSINESS_CONFIRMED,
          OrderWorkflowStatus.WAITING_DELIVERY_OFFERS,
          OrderWorkflowStatus.DELIVERY_OFFER_RECEIVED,
        ],
      })
      .orderBy('order.createdAt', 'ASC')
      .getMany();

    if (!coverage) return orders;
    return orders
      .filter((order) => this.isOrderInCoverage(order, coverage))
      .map((order) => {
        order.deliveryOffers = (order.deliveryOffers ?? []).filter(
          (offer) => offer.deliveryId === coverage.deliveryId,
        );
        return order;
      });
  }

  async findByDelivery(deliveryId: string): Promise<Order[]> {
    return this.orderRepository.find({
      where: { deliveryId },
      relations: { items: true, deliveryOffers: true },
      order: { createdAt: 'DESC' },
    });
  }

  async assignDelivery(
    id: string,
    delivery: DeliveryAssignmentInput,
  ): Promise<Order | null> {
    const order = await this.findById(id);
    if (!order || order.deliveryId) return order;
    await this.orderRepository.update(id, {
      deliveryId: delivery.deliveryId,
      deliveryDriverId: delivery.deliveryId,
      deliveryName: delivery.deliveryName ?? null,
      deliveryPhotoPath: delivery.deliveryPhotoPath ?? null,
      deliveryCompanyId: delivery.deliveryCompanyId ?? null,
      deliveryCompanyName: delivery.deliveryCompanyName ?? null,
      deliveryVehicleType: delivery.deliveryVehicleType ?? null,
      deliveryVehiclePlate: delivery.deliveryVehiclePlate ?? null,
      trackingStage: 'goingToRestaurant',
    });
    return this.findById(id);
  }

  async submitDeliveryOffer(
    orderId: string,
    delivery: {
      deliveryId: string;
      deliveryName?: string;
      deliveryPhotoPath?: string;
      deliveryCompanyId?: string;
      deliveryCompanyName?: string;
      deliveryVehicleType?: string;
      deliveryVehiclePlate?: string;
      amount: number;
      note?: string;
    },
    coverage: DeliveryCoverage,
  ): Promise<Order | null> {
    if (
      !Number.isFinite(Number(delivery.amount)) ||
      Number(delivery.amount) <= 0
    ) {
      return null;
    }
    const order = await this.findById(orderId);
    if (!order || order.deliveryId) return order;
    if (!order.businessConfirmed) return null;
    if (
      ![
        OrderWorkflowStatus.BUSINESS_CONFIRMED,
        OrderWorkflowStatus.WAITING_DELIVERY_OFFERS,
        OrderWorkflowStatus.DELIVERY_OFFER_RECEIVED,
      ].includes(order.workflowStatus)
    ) {
      return null;
    }
    if (
      order.status !== OrderStatus.PENDING &&
      order.status !== OrderStatus.ACCEPTED
    ) {
      return order;
    }
    if (!this.isOrderInCoverage(order, coverage)) return null;

    const existing = await this.offerRepository.findOneBy({
      orderId,
      deliveryId: delivery.deliveryId,
    });
    const offer = this.offerRepository.create({
      ...(existing ?? {}),
      orderId,
      deliveryId: delivery.deliveryId,
      deliveryName: delivery.deliveryName ?? null,
      deliveryPhotoPath: delivery.deliveryPhotoPath ?? null,
      deliveryCompanyId: delivery.deliveryCompanyId ?? null,
      deliveryCompanyName: delivery.deliveryCompanyName ?? null,
      deliveryVehicleType: delivery.deliveryVehicleType ?? null,
      deliveryVehiclePlate: delivery.deliveryVehiclePlate ?? null,
      amount: Number(delivery.amount),
      note: delivery.note ?? '',
      status: DeliveryOfferStatus.PENDING,
      order,
    });
    await this.offerRepository.save(offer);
    if (order.workflowStatus !== OrderWorkflowStatus.DELIVERY_OFFER_RECEIVED) {
      await this.orderRepository.update(orderId, {
        workflowStatus: OrderWorkflowStatus.DELIVERY_OFFER_RECEIVED,
      });
    }
    return this.findById(orderId);
  }

  async acceptDeliveryOffer(
    orderId: string,
    offerId: string,
    payment?: { method?: string; status?: string },
  ): Promise<Order | null> {
    const requestedPaymentMethod = Object.values(PaymentMethod).find(
      (method) => method === payment?.method,
    );
    const requestedPaymentStatus = Object.values(PaymentStatus).find(
      (status) => status === payment?.status,
    );
    const isQrPayment = requestedPaymentMethod === PaymentMethod.TRANSFER;
    if (isQrPayment && !(await this.financeService.getActiveHamuiQr())) {
      return null;
    }
    const assignment = await this.orderRepository.manager.transaction(
      async (manager) => {
        const orders = manager.getRepository(Order);
        const offers = manager.getRepository(DeliveryOffer);
        const order = await orders
          .createQueryBuilder('order')
          .leftJoinAndSelect('order.items', 'item')
          .setLock('pessimistic_write')
          .where('order.id = :orderId', { orderId })
          .getOne();
        if (!order || order.deliveryId || !order.businessConfirmed) return null;
        if (
          ![
            OrderWorkflowStatus.BUSINESS_CONFIRMED,
            OrderWorkflowStatus.WAITING_DELIVERY_OFFERS,
            OrderWorkflowStatus.DELIVERY_OFFER_RECEIVED,
          ].includes(order.workflowStatus)
        ) {
          return null;
        }
        const offer = await offers.findOneBy({ id: offerId, orderId });
        if (!offer || offer.status !== DeliveryOfferStatus.PENDING) return null;

        const calculation = await this.revalidateOrderPromotions(
          manager,
          order,
          Number(offer.amount),
        );

        await offers.update(
          { orderId, status: DeliveryOfferStatus.PENDING },
          { status: DeliveryOfferStatus.REJECTED },
        );
        await offers.update(offer.id, {
          status: DeliveryOfferStatus.ACCEPTED,
        });
        const assignmentId = randomUUID();
        const commission = Number(order.platformCommission ?? 0);
        Object.assign(order, {
          status: OrderStatus.ACCEPTED,
          deliveryId: offer.deliveryId,
          deliveryDriverId: offer.deliveryId,
          deliveryName: offer.deliveryName,
          deliveryPhotoPath: offer.deliveryPhotoPath,
          deliveryCompanyId: offer.deliveryCompanyId,
          deliveryCompanyName: offer.deliveryCompanyName,
          deliveryVehicleType: offer.deliveryVehicleType,
          deliveryVehiclePlate: offer.deliveryVehiclePlate,
          deliveryFeeOriginal: calculation.deliveryFeeOriginal,
          deliveryDiscount: calculation.deliveryDiscount,
          deliveryFee: calculation.deliveryFeeFinal,
          subtotal: calculation.subtotal,
          discount: calculation.productDiscount,
          total: Number((calculation.total + commission).toFixed(2)),
          appliedPromotionIds: calculation.appliedPromotions.map(
            (promotion) => promotion.promotionId,
          ),
          promotionSnapshot: calculation.appliedPromotions.map(
            (promotion): Record<string, unknown> => ({ ...promotion }),
          ),
          promotionReason:
            calculation.appliedPromotions
              .map((promotion) => promotion.reason)
              .join(', ') || null,
          promotionValidatedAt: calculation.validatedAt,
          trackingStage: 'waitingDeliveryLocation',
          verificationStatus: 'waitingDeliveryPickup',
          workflowStatus: isQrPayment
            ? OrderWorkflowStatus.WAITING_PAYMENT
            : OrderWorkflowStatus.DELIVERY_ASSIGNED,
          assignmentId,
          frozenAt: new Date(),
          paymentMethod: requestedPaymentMethod ?? order.paymentMethod,
          paymentStatus: isQrPayment
            ? PaymentStatus.PENDING
            : (requestedPaymentStatus ?? order.paymentStatus),
        });
        await orders.save(order);
        await this.promotionPricing.redeem(manager, orderId, calculation);
        return { offer, order, assignmentId };
      },
    );
    if (!assignment) return null;
    const saved = await this.findById(orderId);
    if (!saved) return null;
    if (isQrPayment) {
      await this.financeService.ensurePaymentInstruction(saved);
    }
    await this.recordOrderEvent(saved, 'DELIVERY_ASSIGNED', {
      deliveryId: assignment.offer.deliveryId,
      userId: assignment.order.userId,
      metadata: { offerId, assignmentId: assignment.assignmentId },
    });
    return saved;
  }

  async updateDeliveryLocation(
    id: string,
    deliveryId: string,
    latitude: number,
    longitude: number,
  ): Promise<Order | null> {
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    const order = await this.findById(id);
    if (!order || !order.deliveryId || order.deliveryId !== deliveryId) {
      return null;
    }
    if ([OrderStatus.CANCELLED, OrderStatus.DELIVERED].includes(order.status)) {
      return null;
    }
    const isOnTheWay = [
      OrderWorkflowStatus.PICKED_UP,
      OrderWorkflowStatus.ON_THE_WAY,
    ].includes(order.workflowStatus);
    await this.orderRepository.update(id, {
      deliveryLatitude: latitude,
      deliveryLongitude: longitude,
      deliveryLocationEnabled: true,
      deliveryLocationUpdatedAt: new Date(),
      trackingStage: isOnTheWay ? 'onTheWay' : 'goingToRestaurant',
      ...(isOnTheWay
        ? {
            status: OrderStatus.ON_THE_WAY,
            workflowStatus: OrderWorkflowStatus.ON_THE_WAY,
          }
        : {}),
    });
    return this.findById(id);
  }

  async markPickedUp(id: string, deliveryId?: string): Promise<Order | null> {
    await this.orderRepository.update(id, {
      status: OrderStatus.ON_THE_WAY,
      preparationStage: 'pickedUp',
      verificationStatus: 'pickedUpByDelivery',
      trackingStage: 'onTheWay',
      pickupVerifiedAt: new Date(),
      workflowStatus: OrderWorkflowStatus.PICKED_UP,
      ...(deliveryId ? { deliveryId, deliveryDriverId: deliveryId } : {}),
    });
    return this.findById(id);
  }

  async markDelivered(id: string): Promise<Order | null> {
    await this.orderRepository.update(id, {
      status: OrderStatus.DELIVERED,
      verificationStatus: 'closed',
      trackingStage: 'delivered',
      deliveredVerifiedAt: new Date(),
      workflowStatus: OrderWorkflowStatus.COMPLETED,
    });
    return this.findById(id);
  }

  async inspectPickupQr(
    id: string,
    data: { token: string; deliveryId: string; assignmentId: string },
  ): Promise<Order | null> {
    const order = await this.findById(id);
    if (
      !order ||
      !order.deliveryId ||
      order.deliveryId !== data.deliveryId ||
      order.assignmentId !== data.assignmentId ||
      order.deliveryPickupQrToken !== data.token ||
      !order.businessConfirmed ||
      order.status !== OrderStatus.ACCEPTED ||
      order.verificationStatus !== 'waitingDeliveryPickup' ||
      order.pickupVerifiedAt
    ) {
      return null;
    }
    return order;
  }

  async confirmPickupQr(
    id: string,
    data: {
      token: string;
      deliveryId: string;
      assignmentId: string;
      cashierId: string;
      shiftId: string;
    },
  ): Promise<Order | null> {
    const order = await this.inspectPickupQr(id, data);
    if (!order) return null;
    await this.orderRepository.update(id, {
      status: OrderStatus.ON_THE_WAY,
      workflowStatus: OrderWorkflowStatus.PICKED_UP,
      preparationStage: 'pickedUp',
      verificationStatus: 'pickedUpByDelivery',
      trackingStage: 'onTheWay',
      pickupVerifiedAt: new Date(),
      pickupVerifiedByCashierId: data.cashierId,
      pickupVerifiedDeliveryId: data.deliveryId,
    });
    const saved = await this.findById(id);
    if (saved) {
      await this.recordOrderEvent(saved, 'PICKED_UP', {
        cashierId: data.cashierId,
        deliveryId: data.deliveryId,
        shiftId: data.shiftId,
      });
    }
    return saved;
  }

  async verifyUserDeliveryQr(
    id: string,
    credential: { token?: string; code?: string },
    deliveryId: string,
  ): Promise<Order | null> {
    const order = await this.findById(id);
    const validCredential = credential.token
      ? order?.userDeliveryQrToken === credential.token
      : Boolean(credential.code && order?.deliveryCode === credential.code);
    if (
      !order ||
      order.deliveryId !== deliveryId ||
      !validCredential ||
      order.deliveredVerifiedAt ||
      ![OrderWorkflowStatus.PICKED_UP, OrderWorkflowStatus.ON_THE_WAY].includes(
        order.workflowStatus,
      )
    ) {
      return null;
    }
    const isDigital = order.paymentMethod === PaymentMethod.TRANSFER;
    if (isDigital && order.paymentStatus !== PaymentStatus.CONFIRMED)
      return null;
    const platformCommission = Number(order.platformCommission ?? 0);
    await this.orderRepository.update(id, {
      status: OrderStatus.DELIVERED,
      workflowStatus: OrderWorkflowStatus.COMPLETED,
      verificationStatus: 'closed',
      trackingStage: 'delivered',
      deliveredVerifiedAt: new Date(),
      deliveredVerifiedByDeliveryId: deliveryId,
      completedByUserId: order.userId,
      paymentStatus: isDigital ? PaymentStatus.CONFIRMED : order.paymentStatus,
      ...(isDigital
        ? {
            platformCommission,
            businessPayout: order.subtotal,
            deliveryPayout: order.deliveryFee,
            paymentDistributedAt: new Date(),
          }
        : {}),
    });
    if (isDigital) {
      await this.upsertPaymentRecord(order, {
        recordType: BusinessPaymentRecordType.TRANSFER,
        status: 'distributed',
        deliveryId,
        platformCommission,
        businessAmount: order.subtotal,
        deliveryAmount: order.deliveryFee,
      });
      await this.financeService.releaseOrderBalances(order, deliveryId);
    }
    const saved = await this.findById(id);
    if (saved) {
      await this.recordOrderEvent(saved, 'COMPLETED', {
        deliveryId,
        userId: order.userId,
        metadata: { method: credential.token ? 'qr' : 'manualCode' },
      });
    }
    return saved;
  }

  async recordCashPayment(
    id: string,
    data: { cashierId: string; shiftId: string },
  ): Promise<BusinessPaymentRecord | null> {
    const order = await this.findById(id);
    if (!order || order.paymentMethod !== PaymentMethod.CASH) return null;
    const existing = await this.paymentRecordRepository.findOneBy({
      orderId: id,
      recordType: BusinessPaymentRecordType.CASH,
    });
    if (existing) return existing;
    const record = await this.upsertPaymentRecord(order, {
      recordType: BusinessPaymentRecordType.CASH,
      status: 'received',
      cashierId: data.cashierId,
      shiftId: data.shiftId,
      businessAmount: order.subtotal,
      deliveryAmount: order.deliveryFee,
      platformCommission: 0,
    });
    await this.orderRepository.update(id, {
      paymentStatus: PaymentStatus.PAID_TO_BUSINESS,
    });
    await this.recordOrderEvent(order, 'CASH_PAYMENT_RECEIVED', {
      cashierId: data.cashierId,
      shiftId: data.shiftId,
      metadata: { amount: order.subtotal },
    });
    return record;
  }

  async getBusinessHistory(businessId: string) {
    const [orders, payments, events] = await Promise.all([
      this.findAllByBusiness(businessId),
      this.paymentRecordRepository.find({
        where: { businessId },
        order: { receivedAt: 'DESC' },
      }),
      this.eventRepository.find({
        where: { businessId },
        order: { timestamp: 'DESC' },
        take: 500,
      }),
    ]);
    const completed = orders.filter((order) =>
      [OrderWorkflowStatus.COMPLETED, OrderWorkflowStatus.DELIVERED].includes(
        order.workflowStatus,
      ),
    );
    return {
      orders,
      payments,
      events,
      summary: {
        completedOrders: completed.length,
        cancelledOrders: orders.filter((order) =>
          [
            OrderWorkflowStatus.CANCELLED,
            OrderWorkflowStatus.BUSINESS_REJECTED,
          ].includes(order.workflowStatus),
        ).length,
        totalSold: payments.reduce(
          (sum, payment) => sum + payment.businessAmount,
          0,
        ),
        totalPending: orders
          .filter(
            (order) =>
              order.paymentStatus !== PaymentStatus.PAID_TO_BUSINESS &&
              order.paymentStatus !== PaymentStatus.PAID_TO_DELIVERY &&
              order.status !== OrderStatus.CANCELLED,
          )
          .reduce((sum, order) => sum + order.subtotal, 0),
      },
    };
  }

  async findAllByBusiness(businessId: string): Promise<Order[]> {
    return this.orderRepository.find({
      where: { businessId },
      relations: { items: true, deliveryOffers: true },
      order: { createdAt: 'DESC' },
    });
  }

  async findVisibleByBusiness(businessId: string): Promise<Order[]> {
    const orders = await this.findAllByBusiness(businessId);
    return orders.filter(
      (order) =>
        order.paymentMethod !== PaymentMethod.TRANSFER ||
        order.paymentStatus === PaymentStatus.CONFIRMED,
    );
  }

  private async upsertPaymentRecord(
    order: Order,
    data: {
      recordType: BusinessPaymentRecordType;
      status: string;
      cashierId?: string;
      deliveryId?: string;
      shiftId?: string;
      platformCommission: number;
      businessAmount: number;
      deliveryAmount: number;
    },
  ) {
    const existing = await this.paymentRecordRepository.findOneBy({
      orderId: order.id,
      recordType: data.recordType,
    });
    return this.paymentRecordRepository.save(
      this.paymentRecordRepository.create({
        ...(existing ?? {}),
        orderId: order.id,
        businessId: order.businessId,
        amount:
          data.recordType === BusinessPaymentRecordType.CASH
            ? data.businessAmount
            : order.total,
        ...data,
      }),
    );
  }

  private recordOrderEvent(
    order: Order,
    actionType: string,
    actor?: {
      cashierId?: string;
      deliveryId?: string;
      userId?: string;
      shiftId?: string;
      metadata?: Record<string, unknown>;
    },
  ) {
    return this.eventRepository.save(
      this.eventRepository.create({
        orderId: order.id,
        businessId: order.businessId,
        actionType,
        workflowStatus: order.workflowStatus,
        cashierId: actor?.cashierId,
        deliveryId: actor?.deliveryId,
        userId: actor?.userId,
        shiftId: actor?.shiftId,
        metadata: actor?.metadata,
      }),
    );
  }

  private isOrderInCoverage(order: Order, coverage: DeliveryCoverage): boolean {
    const orderZone = this.normalizeZone(order.businessZone);
    const deliveryZone = this.normalizeZone(coverage.zone);
    if (orderZone && deliveryZone && orderZone === deliveryZone) return true;

    const hasOffer = (order.deliveryOffers?.length ?? 0) > 0;
    if (hasOffer) return false;
    const visibleSince = order.businessConfirmedAt ?? order.createdAt;
    const ageMinutes = Math.max(
      0,
      (Date.now() - new Date(visibleSince).getTime()) / 60000,
    );
    const delay = coverage.expansionDelayMinutes ?? 5;
    if (ageMinutes < delay) return false;

    const distance = this.distanceKm(
      order.businessLatitude,
      order.businessLongitude,
      coverage.latitude,
      coverage.longitude,
    );
    if (distance == null) return false;
    const radius =
      ageMinutes >= delay * 3
        ? (coverage.expandedRadiusKm ?? 10)
        : (coverage.initialRadiusKm ?? 5);
    return distance <= radius;
  }

  private normalizeZone(value?: string | null): string {
    return (value ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
  }

  private distanceKm(
    lat1?: number | null,
    lon1?: number | null,
    lat2?: number | null,
    lon2?: number | null,
  ): number | null {
    if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return null;
    const radians = (degrees: number) => (degrees * Math.PI) / 180;
    const dLat = radians(lat2! - lat1!);
    const dLon = radians(lon2! - lon1!);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(radians(lat1!)) *
        Math.cos(radians(lat2!)) *
        Math.sin(dLon / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
}
