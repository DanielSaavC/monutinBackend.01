import {
  QUOTATION_REALTIME_CHANNEL,
  QuotationRealtimeSubscriber,
} from './quotation-realtime.subscriber';
import type { DataSource } from 'typeorm';
import type { AppGateway } from './app.gateway';
import type { NotificationsService } from './notifications/notifications.service';

describe('QuotationRealtimeSubscriber', () => {
  function fixture() {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const connection = {
      on: jest.fn((event: string, listener: (...args: unknown[]) => void) => {
        listeners.set(event, listener);
      }),
      removeListener: jest.fn(),
    };
    const runner = {
      databaseConnection: connection,
      isReleased: false,
      connect: jest.fn().mockResolvedValue(undefined),
      query: jest.fn().mockResolvedValue(undefined),
      release: jest.fn().mockImplementation(() => {
        runner.isReleased = true;
        return Promise.resolve();
      }),
    };
    const dataSource = { createQueryRunner: jest.fn(() => runner) };
    const gateway = { emitQuotationNotification: jest.fn() };
    const notifications = { ingestQuotation: jest.fn().mockResolvedValue(1) };
    const subscriber = new QuotationRealtimeSubscriber(
      dataSource as unknown as DataSource,
      gateway as unknown as AppGateway,
      notifications as unknown as NotificationsService,
    );
    return { subscriber, gateway, notifications, runner, listeners };
  }

  it('routes a valid database event to explicit socket rooms', async () => {
    const { subscriber, gateway, runner, listeners } = fixture();
    subscriber.onModuleInit();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(runner.query).toHaveBeenCalledWith(
      `LISTEN ${QUOTATION_REALTIME_CHANNEL}`,
    );
    listeners.get('notification')?.({
      channel: QUOTATION_REALTIME_CHANNEL,
      payload: JSON.stringify({
        event: 'quotationPublished',
        businessIds: ['business-1'],
        payload: { requestId: 'request-1' },
      }),
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(gateway.emitQuotationNotification).toHaveBeenCalledWith({
      event: 'quotationPublished',
      eventId: undefined,
      userId: undefined,
      businessIds: ['business-1'],
      admin: false,
      payload: { requestId: 'request-1' },
    });
    await subscriber.onModuleDestroy();
  });

  it('ignores malformed and unknown events', async () => {
    const { subscriber, gateway, notifications, listeners } = fixture();
    subscriber.onModuleInit();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const notify = listeners.get('notification');

    notify?.({ channel: QUOTATION_REALTIME_CHANNEL, payload: '{invalid' });
    notify?.({
      channel: QUOTATION_REALTIME_CHANNEL,
      payload: JSON.stringify({
        event: 'broadcastEverything',
        payload: { requestId: 'request-1' },
      }),
    });

    expect(gateway.emitQuotationNotification).not.toHaveBeenCalled();
    expect(notifications.ingestQuotation).not.toHaveBeenCalled();
    await subscriber.onModuleDestroy();
  });

  it('does not emit a duplicate domain event when persistence deduplicates it', async () => {
    const { subscriber, gateway, notifications, listeners } = fixture();
    notifications.ingestQuotation
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(0);
    subscriber.onModuleInit();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const notify = listeners.get('notification');
    const message = {
      channel: QUOTATION_REALTIME_CHANNEL,
      payload: JSON.stringify({
        event: 'quotationOfferCreated',
        eventId: 'quotation-event-1',
        userId: 'customer-1',
        payload: { requestId: 'request-1' },
      }),
    };

    notify?.(message);
    notify?.(message);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(notifications.ingestQuotation).toHaveBeenCalledTimes(2);
    expect(gateway.emitQuotationNotification).toHaveBeenCalledTimes(1);
    await subscriber.onModuleDestroy();
  });
});
