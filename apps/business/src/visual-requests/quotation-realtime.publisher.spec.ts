import { QuotationRealtimePublisher } from './quotation-realtime.publisher';

describe('QuotationRealtimePublisher', () => {
  it('publishes a small private routing envelope without commercial details', async () => {
    const dataSource = { query: jest.fn().mockResolvedValue([]) };
    const publisher = new QuotationRealtimePublisher(dataSource as any);

    await publisher.publish({
      event: 'quotationOfferCreated',
      eventId: 'event-1',
      userId: ' customer-1 ',
      businessIds: ['business-1', 'business-1', ''],
      payload: {
        requestId: 'request-1',
        offerId: 'offer-1',
        price: 999,
        privateLatitude: -17.3,
      },
    });

    expect(dataSource.query).toHaveBeenCalledTimes(1);
    const [, parameters] = dataSource.query.mock.calls[0];
    const envelope = JSON.parse(parameters[1]);
    expect(envelope).toEqual({
      event: 'quotationOfferCreated',
      eventId: 'event-1',
      userId: 'customer-1',
      businessIds: ['business-1'],
      admin: false,
      payload: { requestId: 'request-1', offerId: 'offer-1' },
    });
  });

  it('does not publish an event without an explicit private destination', async () => {
    const dataSource = { query: jest.fn() };
    const publisher = new QuotationRealtimePublisher(dataSource as any);

    await publisher.publish({
      event: 'quotationClosed',
      payload: { requestId: 'request-1' },
    });

    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('does not fail the committed workflow if realtime delivery is unavailable', async () => {
    const dataSource = {
      query: jest.fn().mockRejectedValue(new Error('connection unavailable')),
    };
    const publisher = new QuotationRealtimePublisher(dataSource as any);

    await expect(
      publisher.publish({
        event: 'quotationExpired',
        userId: 'customer-1',
        payload: { requestId: 'request-1' },
      }),
    ).resolves.toBeUndefined();
  });
});
