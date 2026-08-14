import type { ConfigService } from '@nestjs/config';
import type {
  NotificationView,
  NotificationsService,
} from '../notifications.service';
import { NotificationPushWorkerService } from './notification-push-worker.service';

const notification: NotificationView = {
  id: '10000000-0000-4000-8000-000000000001',
  eventId: 'event-1',
  recipientKey: 'user:customer-1',
  recipientUserId: 'customer-1',
  businessId: null,
  recipientRole: 'user',
  appType: 'customer',
  type: 'order.ready',
  title: 'Pedido listo',
  body: 'Tu pedido esta listo.',
  resourceType: 'order',
  resourceId: 'order-1',
  route: '/order/order-1',
  payload: { orderId: 'order-1' },
  playSound: true,
  sound: 'hamui.wav',
  createdAt: '2026-07-21T10:00:00.000Z',
  readAt: null,
};

describe('NotificationPushWorkerService', () => {
  function fixture(configured: boolean, failed = 0) {
    const config = { get: jest.fn().mockReturnValue(undefined) };
    const notifications = {
      claimPush: jest.fn().mockResolvedValue(notification),
      markPushDispatched: jest.fn().mockResolvedValue(undefined),
      releasePushClaim: jest.fn().mockResolvedValue(undefined),
      claimPendingPushBatch: jest.fn().mockResolvedValue([]),
    };
    const push = {
      dispatch: jest.fn().mockResolvedValue({
        configured,
        attempted: configured ? 1 : 0,
        sent: configured && failed === 0 ? 1 : 0,
        deactivated: 0,
        failed,
      }),
    };
    const worker = new NotificationPushWorkerService(
      config as unknown as ConfigService,
      notifications as unknown as NotificationsService,
      push,
    );
    return { notifications, push, worker };
  }

  it('marks a claimed notification only after configured push succeeds', async () => {
    const { notifications, push, worker } = fixture(true);

    await worker.deliver(notification);

    expect(push.dispatch).toHaveBeenCalledWith(notification);
    expect(notifications.markPushDispatched).toHaveBeenCalledWith(
      notification.id,
    );
    expect(notifications.releasePushClaim).not.toHaveBeenCalled();
  });

  it('releases the lease without consuming attempts while FCM is disabled', async () => {
    const { notifications, worker } = fixture(false);

    await worker.deliver(notification);

    expect(notifications.releasePushClaim).toHaveBeenCalledWith(
      notification.id,
    );
    expect(notifications.markPushDispatched).not.toHaveBeenCalled();
  });

  it('leaves retryable failures pending until the lease expires', async () => {
    const { notifications, worker } = fixture(true, 1);

    await worker.deliver(notification);

    expect(notifications.markPushDispatched).not.toHaveBeenCalled();
    expect(notifications.releasePushClaim).not.toHaveBeenCalled();
  });
});
