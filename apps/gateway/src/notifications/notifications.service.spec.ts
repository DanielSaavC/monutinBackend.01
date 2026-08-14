import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { NotificationsService } from './notifications.service';

const notificationId = '10000000-0000-4000-8000-000000000001';

function deduplicatingInsertQuery() {
  const inserted = new Set<string>();
  const parameterCalls: unknown[][] = [];
  const query = jest.fn((_sql: string, parameters: unknown[]) => {
    parameterCalls.push(parameters);
    const eventId =
      typeof parameters[0] === 'string' ? parameters[0] : 'invalid-event';
    const recipientKey =
      typeof parameters[1] === 'string' ? parameters[1] : 'invalid-recipient';
    const key = `${eventId}|${recipientKey}`;
    if (inserted.has(key)) return Promise.resolve([{ id: null }]);
    inserted.add(key);
    return Promise.resolve([{ id: notificationId }]);
  });
  return { parameterCalls, query };
}

describe('NotificationsService', () => {
  it('persists one notification for the same eventId and recipient', async () => {
    const { parameterCalls, query } = deduplicatingInsertQuery();
    const service = new NotificationsService({
      query,
    } as unknown as DataSource);
    const event = {
      event: 'quotationOfferCreated' as const,
      eventId: 'quotation-event-1',
      userId: 'customer-1',
      businessIds: ['business-1'],
      payload: { requestId: 'request-1', offerId: 'offer-1' },
    };

    await expect(service.ingestQuotation(event)).resolves.toBe(1);
    await expect(service.ingestQuotation(event)).resolves.toBe(0);

    expect(query).toHaveBeenCalledTimes(2);
    expect(parameterCalls[0]?.[1]).toBe('user:customer-1');
    expect(parameterCalls[0]?.[14]).toBe('hamui.wav');
  });

  it('persists two different eventIds for the same recipient', async () => {
    const { query } = deduplicatingInsertQuery();
    const service = new NotificationsService({
      query,
    } as unknown as DataSource);
    const base = {
      event: 'quotationOfferCreated' as const,
      userId: 'customer-1',
      payload: { requestId: 'request-1', offerId: 'offer-1' },
    };

    await expect(
      service.ingestQuotation({ ...base, eventId: 'event-a' }),
    ).resolves.toBe(1);
    await expect(
      service.ingestQuotation({ ...base, eventId: 'event-b' }),
    ).resolves.toBe(1);
  });

  it('scopes list and mutations to the authenticated app recipient', async () => {
    const row = {
      id: notificationId,
      eventId: 'event-1',
      recipientKey: 'user:customer-1',
      recipientUserId: 'customer-1',
      businessId: null,
      recipientRole: 'user',
      appType: 'customer',
      type: 'order.ready',
      title: 'Pedido listo',
      body: 'Tu pedido está listo.',
      resourceType: 'order',
      resourceId: 'order-1',
      route: '/order/order-1',
      payload: { orderId: 'order-1' },
      playSound: true,
      sound: 'hamui.wav',
      createdAt: new Date('2026-07-21T10:00:00.000Z'),
      readAt: null,
    };
    const parameterCalls: unknown[][] = [];
    const responses: unknown[][] = [[row], [{ count: 1 }], []];
    const query = jest.fn((_sql: string, parameters: unknown[]) => {
      parameterCalls.push(parameters);
      return Promise.resolve(responses.shift() ?? []);
    });
    const service = new NotificationsService({
      query,
    } as unknown as DataSource);
    const user = {
      sub: 'customer-1',
      roles: ['user'],
      appType: 'customer',
    };

    const page = await service.list(user, { limit: 20 });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      recipientUserId: 'customer-1',
      sound: 'hamui.wav',
    });
    expect(parameterCalls[0]?.[0]).toEqual(['user:customer-1']);
    expect(parameterCalls[0]?.[1]).toBe('customer');

    await expect(service.markRead(user, notificationId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(parameterCalls[2]).toEqual([
      notificationId,
      ['user:customer-1'],
      'customer',
    ]);
  });

  it('uses role-specific business scopes so a cashier cannot read partner rows', async () => {
    const parameterCalls: unknown[][] = [];
    const responses: unknown[][] = [[], [{ count: 0 }]];
    const query = jest.fn((_sql: string, parameters: unknown[]) => {
      parameterCalls.push(parameters);
      return Promise.resolve(responses.shift() ?? []);
    });
    const service = new NotificationsService({
      query,
    } as unknown as DataSource);

    await service.list(
      {
        sub: 'cashier-user',
        roles: ['cashier'],
        appType: 'cashier',
        businessId: 'business-1',
      },
      { limit: 20 },
    );

    expect(parameterCalls[0]?.[0]).toEqual(['cashier:business-1']);
    expect(parameterCalls[0]?.[1]).toBe('cashier');
  });

  it('upserts a device with recipient keys derived from the authenticated app', async () => {
    const parameters: unknown[][] = [];
    const query = jest.fn((_sql: string, values: unknown[]) => {
      parameters.push(values);
      return Promise.resolve([
        {
          id: notificationId,
          appType: 'partners',
          platform: 'android',
          createdAt: new Date('2026-07-21T10:00:00.000Z'),
          updatedAt: new Date('2026-07-21T10:00:00.000Z'),
        },
      ]);
    });
    const service = new NotificationsService({
      query,
    } as unknown as DataSource);

    const result = await service.registerDevice(
      {
        sub: 'partner-user',
        roles: ['business'],
        appType: 'partners',
        businessIds: ['business-1', 'business-2'],
      },
      {
        token: 'fcm-device-token-with-safe-length-123',
        platform: 'android',
        appType: 'partners',
      },
    );

    expect(result).toMatchObject({
      id: notificationId,
      appType: 'partners',
      platform: 'android',
    });
    expect(parameters[0]?.[2]).toBe('partner-user');
    expect(parameters[0]?.[5]).toEqual([
      'business:business-1',
      'business:business-2',
    ]);
  });

  it('rejects cross-app device registration before writing a token', async () => {
    const query = jest.fn();
    const service = new NotificationsService({
      query,
    } as unknown as DataSource);

    await expect(
      service.registerDevice(
        { sub: 'customer-1', roles: ['user'], appType: 'customer' },
        {
          token: 'fcm-device-token-with-safe-length-123',
          platform: 'android',
          appType: 'admin',
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(query).not.toHaveBeenCalled();
  });

  it('requires an explicit appType claim for an ambiguous multi-role token', async () => {
    const query = jest.fn();
    const service = new NotificationsService({
      query,
    } as unknown as DataSource);

    await expect(
      service.registerDevice(
        {
          sub: 'multi-role-user',
          roles: ['user', 'business'],
          businessId: 'business-1',
        },
        {
          token: 'fcm-device-token-with-safe-length-123',
          platform: 'android',
          appType: 'customer',
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(query).not.toHaveBeenCalled();
  });

  it('unregisters idempotently within the authenticated user and app scope', async () => {
    const parameters: unknown[][] = [];
    const query = jest.fn((_sql: string, values: unknown[]) => {
      parameters.push(values);
      return Promise.resolve([]);
    });
    const service = new NotificationsService({
      query,
    } as unknown as DataSource);
    const token = 'fcm-device-token-with-safe-length-123';

    await expect(
      service.unregisterDevice(
        { sub: 'customer-1', roles: ['user'], appType: 'customer' },
        token,
      ),
    ).resolves.toEqual({ deleted: false });

    expect(parameters[0]?.[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(parameters[0]?.[0]).not.toBe(token);
    expect(parameters[0]?.slice(1)).toEqual(['customer-1', 'customer']);
  });
});
