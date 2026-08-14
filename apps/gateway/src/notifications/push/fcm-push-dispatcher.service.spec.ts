import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { NotificationView } from '../notifications.service';
import {
  FcmPushDispatcherService,
  fcmDataMessage,
} from './fcm-push-dispatcher.service';

const notification: NotificationView = {
  id: '10000000-0000-4000-8000-000000000001',
  eventId: 'order:1:ready',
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

describe('FcmPushDispatcherService', () => {
  it('builds a data-only message so the app owns dedupe and sound', () => {
    const request = fcmDataMessage('device-token', notification);
    const decoded = JSON.parse(
      request.message.data.notification,
    ) as NotificationView;

    expect(request.message).not.toHaveProperty('notification');
    expect(request.message.data.kind).toBe('persistent_notification');
    expect(decoded).toMatchObject({
      id: notification.id,
      eventId: notification.eventId,
      playSound: true,
      sound: 'hamui.wav',
    });
    expect(request.message.apns.payload.aps).not.toHaveProperty('sound');
  });

  it('is a safe no-op when Firebase credentials are not configured', async () => {
    const config = { get: jest.fn().mockReturnValue(undefined) };
    const dataSource = { query: jest.fn() };
    const dispatcher = new FcmPushDispatcherService(
      config as unknown as ConfigService,
      dataSource as unknown as DataSource,
    );

    await expect(dispatcher.dispatch(notification)).resolves.toEqual({
      configured: false,
      attempted: 0,
      sent: 0,
      deactivated: 0,
      failed: 0,
    });
    expect(dataSource.query).not.toHaveBeenCalled();
  });
});
