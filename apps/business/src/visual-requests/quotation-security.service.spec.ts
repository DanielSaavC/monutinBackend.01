import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { Business } from '../entities/business.entity';
import {
  BusinessQuotation,
  BusinessQuotationStatus,
  QuotationRecipientStatus,
  QuotationRequest,
  QuotationRequestEvent,
  QuotationRequestRecipient,
  QuotationRequestStatus,
  UncoveredDemandReport,
  UncoveredDemandStatus,
  UncoveredDemandSubscription,
} from './entities/visual-request.entity';
import { QuotationRequestsService } from './quotation-requests.service';
import { QuotationRealtimePublisher } from './quotation-realtime.publisher';
import { VisualRecognitionService } from './visual-recognition.service';

type RepositoryDouble = Record<string, jest.Mock>;

const repositoryDouble = (): RepositoryDouble => ({
  create: jest.fn((value: unknown): unknown => value),
  delete: jest.fn(),
  find: jest.fn().mockResolvedValue([]),
  findBy: jest.fn().mockResolvedValue([]),
  findOne: jest.fn().mockResolvedValue(null),
  findOneBy: jest.fn().mockResolvedValue(null),
  save: jest.fn((value: unknown): Promise<unknown> => Promise.resolve(value)),
  update: jest.fn(),
});

function fixture() {
  const repositories = new Map<unknown, RepositoryDouble>();
  const repo = (entity: unknown) => {
    if (!repositories.has(entity)) repositories.set(entity, repositoryDouble());
    return repositories.get(entity)!;
  };
  const manager = { getRepository: jest.fn(repo) };
  const dataSource = {
    getRepository: jest.fn(repo),
    transaction: jest.fn(
      (work: (value: typeof manager) => unknown): Promise<unknown> =>
        Promise.resolve(work(manager)),
    ),
  };
  const config = {
    get: jest.fn((_key: string, fallback?: unknown) => fallback),
  };
  const recognition = {
    signedRequestImages: jest.fn().mockResolvedValue([]),
  };
  const realtime = { publish: jest.fn().mockResolvedValue(undefined) };
  const service = new QuotationRequestsService(
    dataSource as unknown as DataSource,
    config as unknown as ConfigService,
    recognition as unknown as VisualRecognitionService,
    realtime as unknown as QuotationRealtimePublisher,
  );
  return {
    service,
    dataSource,
    manager,
    recognition,
    realtime,
    repo,
  };
}

function request(overrides: Partial<QuotationRequest> = {}): QuotationRequest {
  return {
    id: 'request-1',
    customerId: 'customer-1',
    status: QuotationRequestStatus.RECEIVING_OFFERS,
    title: 'Filtro de aceite',
    description: 'Para vehiculo de prueba',
    categoryId: 'category-1',
    categoryName: 'Repuestos y herramientas',
    subcategoryId: 'subcategory-1',
    subcategoryName: 'Repuestos de motor',
    quantity: 2,
    initialFulfillment: 'pickup',
    approximateZone: 'Centro',
    privateLatitude: -17.39,
    privateLongitude: -66.16,
    radiusKm: 5,
    detectedTexts: [],
    attributes: [],
    acceptedOfferId: null!,
    orderId: null!,
    expiresAt: new Date(Date.now() + 60_000),
    ...overrides,
  } as QuotationRequest;
}

function offer(
  id: string,
  businessId: string,
  status = BusinessQuotationStatus.PUBLISHED,
): BusinessQuotation {
  return {
    id,
    requestId: 'request-1',
    businessId,
    businessName: `Negocio ${businessId}`,
    productName: 'Filtro de aceite',
    unitPrice: 25,
    availableQuantity: 4,
    totalPrice: 50,
    preparationMinutes: 10,
    pickupAvailable: true,
    deliveryAvailable: true,
    notes: '',
    matchType: 'exact',
    status,
    expiresAt: new Date(Date.now() + 60_000),
  } as BusinessQuotation;
}

describe('QuotationRequestsService privacy and ownership', () => {
  it('does not query or expose offers when the customer does not own the request', async () => {
    const { service, repo } = fixture();
    const requests = repo(QuotationRequest);
    const offers = repo(BusinessQuotation);
    requests.findOneBy.mockImplementation((where: { customerId?: string }) =>
      Promise.resolve(where.customerId === 'customer-1' ? request() : null),
    );

    await expect(
      service.offersForCustomer('customer-2', 'request-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(offers.find).not.toHaveBeenCalled();
  });

  it('rejects a partner business outside the authenticated account before reading a recipient', async () => {
    const { service, repo } = fixture();
    const recipients = repo(QuotationRequestRecipient);

    await expect(
      service.partnerDetail(['business-a'], 'request-1', 'business-b'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(recipients.findOne).not.toHaveBeenCalled();
  });

  it('loads only the offer belonging to the exact recipient business', async () => {
    const { service, repo } = fixture();
    const requests = request();
    const recipient = {
      requestId: requests.id,
      businessId: 'business-a',
      request: requests,
      status: QuotationRecipientStatus.VIEWED,
      readAt: new Date(),
      matchScore: 0.9,
      matchReasons: ['business_type'],
      approximateDistanceKm: 2,
    } as QuotationRequestRecipient;
    const ownOffer = offer('offer-a', 'business-a');
    const recipients = repo(QuotationRequestRecipient);
    const offers = repo(BusinessQuotation);
    recipients.findOne.mockResolvedValue(recipient);
    offers.findOneBy.mockImplementation(
      (where: { requestId?: string; businessId?: string }) =>
        Promise.resolve(
          where.requestId === requests.id && where.businessId === 'business-a'
            ? ownOffer
            : null,
        ),
    );

    const result = await service.partnerDetail(
      ['business-a', 'business-b'],
      requests.id,
      'business-a',
    );

    expect(result.ownOffer).toEqual(expect.objectContaining({ id: 'offer-a' }));
    expect(offers.findOneBy).toHaveBeenCalledWith({
      requestId: requests.id,
      businessId: 'business-a',
    });
    expect(result.ownOffer).not.toEqual(
      expect.objectContaining({ businessId: 'business-b' }),
    );
  });
});

describe('QuotationRequestsService offer acceptance concurrency contract', () => {
  function acceptanceFixture(selectedOfferId = 'offer-a') {
    const base = fixture();
    const accepted = offer(
      'offer-a',
      'business-a',
      BusinessQuotationStatus.ACCEPTED,
    );
    const selectedRequest = request({
      acceptedOfferId: selectedOfferId,
      status: QuotationRequestStatus.CONVERTING_TO_ORDER,
      initialFulfillment: 'pickup',
    });
    const requests = base.repo(QuotationRequest);
    const offers = base.repo(BusinessQuotation);
    const businesses = base.repo(Business);
    const recipients = base.repo(QuotationRequestRecipient);
    const events = base.repo(QuotationRequestEvent);
    const queryBuilder: Record<string, jest.Mock> = {};
    for (const method of ['addSelect', 'setLock', 'where', 'andWhere']) {
      queryBuilder[method] = jest.fn(() => queryBuilder);
    }
    queryBuilder.getOne = jest.fn().mockResolvedValue(selectedRequest);
    requests.createQueryBuilder = jest.fn(() => queryBuilder);
    offers.findOneBy.mockImplementation(
      (where: { id?: string; requestId?: string }) =>
        Promise.resolve(
          where.id === accepted.id && where.requestId === selectedRequest.id
            ? accepted
            : null,
        ),
    );
    businesses.findOneBy.mockResolvedValue({
      id: 'business-a',
      name: 'Negocio A',
      address: 'Calle 1',
      zone: 'Centro',
      latitude: -17.4,
      longitude: -66.1,
    });
    recipients.find.mockResolvedValue([
      { requestId: selectedRequest.id, businessId: 'business-a' },
      { requestId: selectedRequest.id, businessId: 'business-b' },
    ]);
    return {
      ...base,
      accepted,
      selectedRequest,
      requests,
      offers,
      events,
    };
  }

  it('is idempotent when the same accepted offer and fulfillment are retried', async () => {
    const value = acceptanceFixture();

    const result = await value.service.acceptOffer(
      'customer-1',
      'request-1',
      'offer-a',
      'pickup',
    );

    expect(result.offer).toEqual(expect.objectContaining({ id: 'offer-a' }));
    expect(result.orderInput).toEqual(
      expect.objectContaining({
        quotationRequestId: 'request-1',
        quotationOfferId: 'offer-a',
      }),
    );
    expect(value.offers.update).not.toHaveBeenCalled();
    expect(value.offers.save).not.toHaveBeenCalled();
    expect(value.requests.save).not.toHaveBeenCalled();
    expect(value.events.save).not.toHaveBeenCalled();
  });

  it('rejects a second distinct offer after one has already been selected', async () => {
    const value = acceptanceFixture();

    await expect(
      value.service.acceptOffer('customer-1', 'request-1', 'offer-b', 'pickup'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(value.offers.update).not.toHaveBeenCalled();
    expect(value.offers.save).not.toHaveBeenCalled();
    expect(value.realtime.publish).not.toHaveBeenCalled();
  });
});

describe('QuotationRequestsService uncovered demand', () => {
  it('counts requests without offers or responses and deduplicates unavailable responses', async () => {
    const { service, repo } = fixture();
    const requests = repo(QuotationRequest);
    const demands = repo(UncoveredDemandReport);
    const recipients = repo(QuotationRequestRecipient);
    const events = repo(QuotationRequestEvent);
    const countQuery = (value: number) => {
      const queryBuilder: Record<string, jest.Mock> = {};
      for (const method of ['leftJoin', 'where', 'andWhere']) {
        queryBuilder[method] = jest.fn(() => queryBuilder);
      }
      queryBuilder.getCount = jest.fn().mockResolvedValue(value);
      return queryBuilder;
    };
    requests.createQueryBuilder = jest
      .fn()
      .mockReturnValueOnce(countQuery(4))
      .mockReturnValueOnce(countQuery(3));
    requests.count = jest.fn().mockResolvedValue(20);
    requests.countBy = jest.fn().mockImplementation(({ status }) => {
      if (status === QuotationRequestStatus.UNMATCHED)
        return Promise.resolve(5);
      if (status === QuotationRequestStatus.CONVERTED_TO_ORDER) {
        return Promise.resolve(8);
      }
      return Promise.resolve(0);
    });
    demands.countBy = jest.fn().mockResolvedValue(2);
    recipients.countBy = jest.fn().mockResolvedValue(6);
    events.countBy = jest.fn().mockResolvedValue(99);

    await expect(service.adminDemandStats()).resolves.toEqual({
      totalRequests: 20,
      openReports: 2,
      unmatchedRequests: 5,
      requestsWithoutOffers: 4,
      requestsWithoutResponses: 3,
      convertedRequests: 8,
      unavailableResponses: 6,
      conversionRate: 0.4,
    });
    expect(recipients.countBy).toHaveBeenCalledWith({
      responseType: 'unavailable',
    });
    expect(events.countBy).not.toHaveBeenCalled();
    expect(demands.save).not.toHaveBeenCalled();
  });

  it('marks a published request as unmatched and creates demand when no business is compatible', async () => {
    const { service, repo, realtime } = fixture();
    const value = request({
      status: QuotationRequestStatus.DRAFT,
      recipientCount: 0,
      barcode: '4006381333931',
    });
    const requests = repo(QuotationRequest);
    const demands = repo(UncoveredDemandReport);
    const subscriptions = repo(UncoveredDemandSubscription);
    const events = repo(QuotationRequestEvent);
    const recipients = repo(QuotationRequestRecipient);
    demands.findOneBy.mockResolvedValue(null);
    demands.findOne.mockResolvedValue(null);
    subscriptions.findOneBy.mockResolvedValue(null);
    recipients.find.mockResolvedValue([]);
    jest.spyOn(service as any, 'privateOwned').mockResolvedValue(value);
    jest
      .spyOn(service as any, 'assertPublishable')
      .mockResolvedValue(undefined);
    jest.spyOn(service as any, 'matchBusinesses').mockResolvedValue([]);
    jest.spyOn(service, 'customerDetail').mockImplementation(() =>
      Promise.resolve({
        ...value,
        images: [],
      }),
    );

    const result = await service.publish('customer-1', value.id, {
      expiresInHours: 24,
    });

    expect(result).toEqual(
      expect.objectContaining({ status: QuotationRequestStatus.UNMATCHED }),
    );
    expect(value.status).toBe(QuotationRequestStatus.UNMATCHED);
    expect(requests.save).toHaveBeenCalled();
    expect(demands.save).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: value.id,
        reason: 'no_compatible_businesses',
        status: UncoveredDemandStatus.NEW,
      }),
    );
    expect(subscriptions.save).toHaveBeenCalledWith(
      expect.objectContaining({
        customerId: value.customerId,
        active: true,
      }),
    );
    expect(events.save).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'REQUEST_UNMATCHED' }),
    );
    expect(realtime.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'quotationClosed',
        userId: value.customerId,
        admin: true,
      }),
    );
  });
});
