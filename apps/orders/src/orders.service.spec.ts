import type { EntityManager, FindOneOptions, Repository } from 'typeorm';
import type { HamuiFinanceService } from './hamui-finance.service';
import { DeliveryCoverage, OrdersService } from './orders.service';
import {
  BusinessPaymentRecord,
  DeliveryOffer,
  Order,
  OrderEvent,
  OrderItem,
  OrderStatus,
  OrderWorkflowStatus,
} from './entities/order.entity';

type CatalogRequestedItem = {
  productId: string;
  quantity: number;
  price?: number;
  productName?: string;
};

type CatalogResolution = {
  business: unknown;
  items: Array<{
    productId: string;
    productName: string;
    price: number;
    quantity: number;
    notes: string | null;
  }>;
};

type OrdersServiceInternals = {
  resolveAndReserveCatalogItems(
    manager: EntityManager,
    businessId: string,
    requestedItems: CatalogRequestedItem[],
  ): Promise<CatalogResolution>;
  releaseReservedStock(id: string, reason: string): Promise<void>;
  isOrderInCoverage(order: Order, coverage: DeliveryCoverage): boolean;
};

const emptyOrderRepository = {} as unknown as Repository<Order>;
const emptyOfferRepository = {} as unknown as Repository<DeliveryOffer>;
const emptyPaymentRecordRepository =
  {} as unknown as Repository<BusinessPaymentRecord>;
const emptyEventRepository = {} as unknown as Repository<OrderEvent>;
const emptyFinanceService = {} as unknown as HamuiFinanceService;

const createService = (
  orderRepository: Repository<Order> = emptyOrderRepository,
): OrdersService =>
  new OrdersService(
    orderRepository,
    emptyOfferRepository,
    emptyPaymentRecordRepository,
    emptyEventRepository,
    emptyFinanceService,
  );

const internalsOf = (service: OrdersService): OrdersServiceInternals =>
  service as unknown as OrdersServiceInternals;

const orderFixture = (patch: Partial<Order>): Order =>
  Object.assign(new Order(), patch);

describe('OrdersService catalog checkout', () => {
  const businessId = '11111111-1111-4111-8111-111111111111';
  const inventoryId = '22222222-2222-4222-8222-222222222222';
  const service = createService();
  const internals = internalsOf(service);

  it('uses the locked server price and reserves inventory stock', async () => {
    const query = jest
      .fn<Promise<unknown[]>, [string, unknown[]?]>()
      .mockResolvedValueOnce([
        {
          id: businessId,
          name: 'Repuestos Norte',
          address: 'Av. 1',
          zone: 'Centro',
          latitude: -17.4,
          longitude: -66.1,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: inventoryId,
          price: 35,
          stock: 4,
          name: 'Filtro de aceite',
          source: 'business_inventory',
        },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    const result = await internals.resolveAndReserveCatalogItems(
      { query } as unknown as EntityManager,
      businessId,
      [
        {
          productId: inventoryId,
          quantity: 2,
          price: 0.01,
          productName: 'alterado',
        },
      ],
    );

    expect(result.items).toEqual([
      expect.objectContaining({
        productId: inventoryId,
        productName: 'Filtro de aceite',
        price: 35,
        quantity: 2,
      }),
    ]);
    expect(query).toHaveBeenNthCalledWith(
      4,
      expect.stringContaining('UPDATE business_inventory_items'),
      [inventoryId, 2],
    );
  });

  it('rejects checkout when locked stock is insufficient', async () => {
    const query = jest
      .fn<Promise<unknown[]>, [string, unknown[]?]>()
      .mockResolvedValueOnce([
        {
          id: businessId,
          name: 'Repuestos Norte',
          address: 'Av. 1',
          zone: 'Centro',
          latitude: -17.4,
          longitude: -66.1,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: inventoryId,
          price: 35,
          stock: 1,
          name: 'Filtro de aceite',
          source: 'business_inventory',
        },
      ])
      .mockResolvedValueOnce([]);

    await expect(
      internals.resolveAndReserveCatalogItems(
        { query } as unknown as EntityManager,
        businessId,
        [{ productId: inventoryId, quantity: 2 }],
      ),
    ).rejects.toThrow('No hay stock suficiente');
  });

  it('releases reserved stock exactly once after cancellation', async () => {
    const order = orderFixture({
      id: 'order-1',
      businessId,
      userId: 'user-1',
      status: OrderStatus.CANCELLED,
      workflowStatus: OrderWorkflowStatus.CANCELLED,
      stockReservedAt: new Date(),
      stockReleasedAt: null,
      appliedPromotionIds: [],
    });
    const saveOrder = jest.fn(
      (value: Order): Promise<Order> => Promise.resolve(value),
    );
    const orderRepository = {
      createQueryBuilder: () => ({
        setLock: () => ({
          where: () => ({ getOne: () => Promise.resolve(order) }),
        }),
      }),
      save: saveOrder,
    };
    const itemRepository = {
      createQueryBuilder: () => ({
        innerJoin: () => ({
          where: () => ({
            getMany: () =>
              Promise.resolve([
                Object.assign(new OrderItem(), {
                  productId: inventoryId,
                  quantity: 2,
                }),
              ]),
          }),
        }),
      }),
    };
    const saveEvent = jest.fn(
      (value: Partial<OrderEvent>): Promise<Partial<OrderEvent>> =>
        Promise.resolve(value),
    );
    const eventRepository = { save: saveEvent };
    const query = jest
      .fn<Promise<unknown[]>, [string, unknown[]?]>()
      .mockResolvedValueOnce([{ id: inventoryId }])
      .mockResolvedValueOnce([]);
    const manager = {
      query,
      getRepository: (entity: unknown): unknown => {
        if (entity === Order) return orderRepository;
        if (entity === OrderItem) return itemRepository;
        if (entity === OrderEvent) return eventRepository;
        throw new Error('Unexpected repository');
      },
    } as unknown as EntityManager;
    const transactionalRepository = {
      manager: {
        transaction: (
          callback: (entityManager: EntityManager) => Promise<unknown>,
        ): Promise<unknown> => callback(manager),
      },
    } as unknown as Repository<Order>;
    const serviceWithTransaction = createService(transactionalRepository);
    const transactionInternals = internalsOf(serviceWithTransaction);

    await transactionInternals.releaseReservedStock(order.id, 'test');
    await transactionInternals.releaseReservedStock(order.id, 'test');

    expect(query).toHaveBeenCalledTimes(2);
    expect(query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('UPDATE business_inventory_items'),
      [inventoryId, 2],
    );
    expect(saveEvent).toHaveBeenCalledTimes(1);
    expect(order.stockReleasedAt).toBeInstanceOf(Date);
  });
});

describe('OrdersService delivery coverage', () => {
  const internals = internalsOf(createService());

  it('prioritizes the business zone, regardless of the customer location', () => {
    const visible = internals.isOrderInCoverage(
      orderFixture({
        businessZone: 'Sacaba Centro',
        businessLatitude: -17.405,
        businessLongitude: -66.04,
        userLatitude: -17.31,
        userLongitude: -66.2,
        deliveryOffers: [],
        createdAt: new Date(),
      }),
      {
        deliveryId: 'driver-1',
        zone: 'sacaba-centro',
        latitude: -17.4,
        longitude: -66.04,
      },
    );

    expect(visible).toBe(true);
  });

  it('expands to a nearby delivery after the configured delay', () => {
    const visible = internals.isOrderInCoverage(
      orderFixture({
        businessZone: 'Sacaba Centro',
        businessLatitude: -17.405,
        businessLongitude: -66.04,
        deliveryOffers: [],
        createdAt: new Date(Date.now() - 6 * 60 * 1000),
      }),
      {
        deliveryId: 'driver-2',
        zone: 'Quintanilla',
        latitude: -17.42,
        longitude: -66.05,
        initialRadiusKm: 5,
        expansionDelayMinutes: 5,
      },
    );

    expect(visible).toBe(true);
  });

  it('does not expand while the order already has an offer', () => {
    const visible = internals.isOrderInCoverage(
      orderFixture({
        businessZone: 'Sacaba Centro',
        businessLatitude: -17.405,
        businessLongitude: -66.04,
        deliveryOffers: [Object.assign(new DeliveryOffer(), { id: 'offer-1' })],
        createdAt: new Date(Date.now() - 20 * 60 * 1000),
      }),
      {
        deliveryId: 'driver-3',
        zone: 'Quintanilla',
        latitude: -17.42,
        longitude: -66.05,
        expandedRadiusKm: 10,
        expansionDelayMinutes: 5,
      },
    );

    expect(visible).toBe(false);
  });
});

describe('OrdersService secure pickup', () => {
  it('rejects a pickup QR belonging to another delivery assignment', async () => {
    const service = createService();
    const order = orderFixture({
      id: 'order-1',
      deliveryId: 'delivery-1',
      assignmentId: 'assignment-1',
      deliveryPickupQrToken: 'secret-token',
      preparationStage: 'ready',
      workflowStatus: OrderWorkflowStatus.READY_FOR_PICKUP,
      status: OrderStatus.ACCEPTED,
      businessConfirmed: true,
      verificationStatus: 'waitingDeliveryPickup',
      pickupVerifiedAt: null,
    });
    jest.spyOn(service, 'findById').mockResolvedValue(order);

    await expect(
      service.inspectPickupQr('order-1', {
        token: 'secret-token',
        deliveryId: 'delivery-2',
        assignmentId: 'assignment-1',
      }),
    ).resolves.toBeNull();
  });

  it('accepts a valid, unused pickup QR for the assigned delivery', async () => {
    const service = createService();
    const order = orderFixture({
      id: 'order-1',
      deliveryId: 'delivery-1',
      assignmentId: 'assignment-1',
      deliveryPickupQrToken: 'secret-token',
      preparationStage: 'ready',
      workflowStatus: OrderWorkflowStatus.READY_FOR_PICKUP,
      status: OrderStatus.ACCEPTED,
      businessConfirmed: true,
      verificationStatus: 'waitingDeliveryPickup',
      pickupVerifiedAt: null,
    });
    jest.spyOn(service, 'findById').mockResolvedValue(order);

    await expect(
      service.inspectPickupQr('order-1', {
        token: 'secret-token',
        deliveryId: 'delivery-1',
        assignmentId: 'assignment-1',
      }),
    ).resolves.toBe(order);
  });
});

describe('OrdersService quotation idempotency', () => {
  it('returns the existing order for a repeated quotation conversion', async () => {
    const existing = orderFixture({
      id: 'order-1',
      quotationRequestId: 'request-1',
      quotationOfferId: 'offer-1',
      items: [],
    });
    const findOne = jest
      .fn<Promise<Order | null>, [FindOneOptions<Order>]>()
      .mockResolvedValue(existing);
    const orders = { findOne };
    const manager = {
      getRepository: (): typeof orders => orders,
    } as unknown as EntityManager;
    const transaction = jest.fn<
      Promise<Order>,
      [(entityManager: EntityManager) => Promise<Order>]
    >((callback) => callback(manager));
    const orderRepository = {
      manager: { transaction },
    } as unknown as Repository<Order>;
    const service = createService(orderRepository);

    await expect(
      service.createFromQuotation({
        quotationRequestId: 'request-1',
        quotationOfferId: 'offer-1',
        userId: 'user-1',
        businessId: '11111111-1111-4111-8111-111111111111',
        subtotal: 10,
        items: [{ productName: 'Filtro', price: 10, quantity: 1 }],
      }),
    ).resolves.toBe(existing);
    expect(findOne).toHaveBeenCalledWith({
      where: { quotationRequestId: 'request-1' },
      relations: { items: true, deliveryOffers: true },
    });
  });
});
