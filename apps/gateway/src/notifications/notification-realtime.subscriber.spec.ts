import type { DataSource } from 'typeorm';
import type { AppGateway } from '../app.gateway';
import type { NotificationsService } from './notifications.service';
import type { NotificationPushWorkerService } from './push/notification-push-worker.service';
import {
  NOTIFICATION_REALTIME_CHANNEL,
  NotificationRealtimeSubscriber,
} from './notification-realtime.subscriber';

const notificationId = '10000000-0000-4000-8000-000000000001';

describe('NotificationRealtimeSubscriber', () => {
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
    const notification = {
      id: notificationId,
      eventId: 'event-1',
      recipientKey: 'user:customer-1',
    };
    const notifications = {
      claimRealtime: jest
        .fn()
        .mockResolvedValueOnce(notification)
        .mockResolvedValue(null),
    };
    const gateway = { emitPersistentNotification: jest.fn() };
    const push = {
      deliver: jest.fn().mockResolvedValue(undefined),
    };
    const subscriber = new NotificationRealtimeSubscriber(
      dataSource as unknown as DataSource,
      notifications as unknown as NotificationsService,
      gateway as unknown as AppGateway,
      push as unknown as NotificationPushWorkerService,
    );
    return {
      subscriber,
      notifications,
      gateway,
      push,
      runner,
      connection,
      listeners,
    };
  }

  it('claims a row before emitting and ignores a repeated database event', async () => {
    const { subscriber, notifications, gateway, push, listeners } = fixture();
    subscriber.onModuleInit();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const notify = listeners.get('notification');
    const message = {
      channel: NOTIFICATION_REALTIME_CHANNEL,
      payload: JSON.stringify({ notificationId }),
    };

    notify?.(message);
    notify?.(message);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(notifications.claimRealtime).toHaveBeenCalledTimes(2);
    expect(gateway.emitPersistentNotification).toHaveBeenCalledTimes(1);
    expect(push.deliver).toHaveBeenCalledTimes(1);
    await subscriber.onModuleDestroy();
  });

  it('does not register duplicate listeners and removes them on shutdown', async () => {
    const { subscriber, connection } = fixture();
    subscriber.onModuleInit();
    subscriber.onModuleInit();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(
      connection.on.mock.calls.filter(([event]) => event === 'notification'),
    ).toHaveLength(1);
    await subscriber.onModuleDestroy();
    expect(connection.removeListener).toHaveBeenCalledWith(
      'notification',
      expect.any(Function),
    );
  });
});
