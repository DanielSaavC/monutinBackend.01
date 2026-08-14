import { AppGateway } from './app.gateway';
import { of } from 'rxjs';
import type { JwtService } from '@nestjs/jwt';
import type { ClientProxy } from '@nestjs/microservices';
import type { Server, Socket } from 'socket.io';
import type { NotificationView } from './notifications/notifications.service';

const orderId = '10000000-0000-4000-8000-000000000001';

describe('AppGateway quotation rooms', () => {
  it('joins only Partner rooms for an authenticated business token', async () => {
    const jwtService = {
      verifyAsync: jest.fn().mockResolvedValue({
        sub: 'user-1',
        roles: ['business'],
        businessId: 'business-1',
        businessIds: ['business-1', 'business-2'],
      }),
    };
    const gateway = new AppGateway(
      jwtService as unknown as JwtService,
      {} as ClientProxy,
    );
    const client = {
      handshake: { auth: { token: 'valid-token' } },
      data: {},
      join: jest.fn(),
      disconnect: jest.fn(),
      id: 'socket-1',
    };

    await gateway.handleConnection(client as unknown as Socket);

    expect(client.join).not.toHaveBeenCalledWith('user_user-1');
    expect(client.join).toHaveBeenCalledWith('role_business');
    expect(client.join).toHaveBeenCalledWith('business_business-1');
    expect(client.join).toHaveBeenCalledWith('business_business-2');
    expect(client.join).toHaveBeenCalledWith(
      'notification:business:business-1',
    );
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  it('does not join Partner rooms with a multi-role Customer token', async () => {
    const jwtService = {
      verifyAsync: jest.fn().mockResolvedValue({
        sub: 'user-1',
        roles: ['user', 'business'],
        businessIds: ['business-1'],
        appType: 'customer',
        aud: 'customer',
      }),
    };
    const gateway = new AppGateway(
      jwtService as unknown as JwtService,
      {} as ClientProxy,
    );
    const client = {
      handshake: { auth: { token: 'valid-customer-token' } },
      data: {},
      join: jest.fn(),
      disconnect: jest.fn(),
      id: 'socket-customer-multirole',
    };

    await gateway.handleConnection(client as unknown as Socket);

    expect(client.join).toHaveBeenCalledWith('user_user-1');
    expect(client.join).toHaveBeenCalledWith('role_user');
    expect(client.join).toHaveBeenCalledWith('notification:user:user-1');
    expect(client.join).not.toHaveBeenCalledWith('role_business');
    expect(client.join).not.toHaveBeenCalledWith('business_business-1');
    expect(client.join).not.toHaveBeenCalledWith(
      'notification:business:business-1',
    );
  });

  it('routes quotation notifications to explicit private rooms', () => {
    const gateway = new AppGateway({} as JwtService, {} as ClientProxy);
    const emit = jest.fn();
    const to = jest.fn().mockReturnValue({ emit });
    gateway.server = { to } as unknown as Server;

    gateway.emitQuotationNotification({
      event: 'quotationOfferCreated',
      userId: 'customer-1',
      businessIds: ['business-1'],
      payload: { requestId: 'request-1' },
    });

    expect(to).toHaveBeenCalledWith(['user_customer-1', 'business_business-1']);
    expect(emit).toHaveBeenCalledWith(
      'quotationOfferCreated',
      expect.objectContaining({
        type: 'quotationOfferCreated',
        requestId: 'request-1',
      }),
    );
    expect(emit).not.toHaveBeenCalledWith('notification', expect.anything());
  });

  it('disconnects before joining rooms when the socket token is invalid', async () => {
    const gateway = new AppGateway(
      {
        verifyAsync: jest.fn().mockRejectedValue(new Error('invalid token')),
      } as unknown as JwtService,
      {} as ClientProxy,
    );
    const client = {
      handshake: { auth: { token: 'invalid-token' } },
      data: {},
      join: jest.fn(),
      disconnect: jest.fn(),
      id: 'socket-2',
    };

    await gateway.handleConnection(client as unknown as Socket);

    expect(client.disconnect).toHaveBeenCalledWith(true);
    expect(client.join).not.toHaveBeenCalled();
  });

  it('does not broadcast when no private destination was supplied', () => {
    const gateway = new AppGateway({} as JwtService, {} as ClientProxy);
    const to = jest.fn();
    gateway.server = { to } as unknown as Server;

    gateway.emitQuotationNotification({
      event: 'quotationExpired',
      payload: { requestId: 'request-1' },
    });

    expect(to).not.toHaveBeenCalled();
  });

  it('emits a persisted notification only to its authorized recipient room', () => {
    const gateway = new AppGateway({} as JwtService, {} as ClientProxy);
    const emit = jest.fn();
    const to = jest.fn().mockReturnValue({ emit });
    gateway.server = { to } as unknown as Server;

    gateway.emitPersistentNotification({
      id: 'notification-1',
      eventId: 'event-1',
      recipientKey: 'user:customer-1',
    } as NotificationView);

    expect(to).toHaveBeenCalledWith('notification:user:customer-1');
    expect(emit).toHaveBeenCalledWith(
      'notification',
      expect.objectContaining({ id: 'notification-1', eventId: 'event-1' }),
    );
  });

  it('allows only a canonical order participant to join its room', async () => {
    const orders = {
      send: jest
        .fn()
        .mockReturnValue(
          of({ id: orderId, userId: 'customer-1', status: 'pending' }),
        ),
    };
    const gateway = new AppGateway(
      {} as JwtService,
      orders as unknown as ClientProxy,
    );
    const client = {
      data: { user: { sub: 'customer-1', roles: ['user'] } },
      join: jest.fn(),
      id: 'socket-customer',
    };

    await expect(
      gateway.handleJoinOrder(orderId, client as unknown as Socket),
    ).resolves.toEqual({ event: 'joined', room: `order_${orderId}` });

    expect(orders.send).toHaveBeenCalledWith(
      { cmd: 'get_order_by_id' },
      orderId,
    );
    expect(client.join).toHaveBeenCalledWith(`order_${orderId}`);
  });

  it('rejects joining and leaving an order owned by another user', async () => {
    const orders = {
      send: jest
        .fn()
        .mockReturnValue(
          of({ id: orderId, userId: 'customer-owner', status: 'pending' }),
        ),
    };
    const gateway = new AppGateway(
      {} as JwtService,
      orders as unknown as ClientProxy,
    );
    const client = {
      data: { user: { sub: 'customer-attacker', roles: ['user'] } },
      join: jest.fn(),
      leave: jest.fn(),
      id: 'socket-attacker',
    };

    await expect(
      gateway.handleJoinOrder(orderId, client as unknown as Socket),
    ).rejects.toThrow('No puedes acceder a este pedido.');
    await expect(
      gateway.handleLeaveOrder(orderId, client as unknown as Socket),
    ).rejects.toThrow('No puedes acceder a este pedido.');

    expect(client.join).not.toHaveBeenCalled();
    expect(client.leave).not.toHaveBeenCalled();
  });

  it('does not let a customer spoof an order status notification', async () => {
    const orders = {
      send: jest
        .fn()
        .mockReturnValue(
          of({ id: orderId, userId: 'customer-1', status: 'pending' }),
        ),
    };
    const gateway = new AppGateway(
      {} as JwtService,
      orders as unknown as ClientProxy,
    );
    const to = jest.fn();
    gateway.server = { to } as unknown as Server;
    const client = {
      data: { user: { sub: 'customer-1', roles: ['user'] } },
    };

    await expect(
      gateway.handleOrderStatusChanged(
        { orderId, status: 'delivered' },
        client as unknown as Socket,
      ),
    ).rejects.toThrow('No puedes acceder a este pedido.');

    expect(to).not.toHaveBeenCalled();
  });

  it('emits only the canonical server status for an owning business', async () => {
    const orders = {
      send: jest.fn().mockReturnValue(
        of({
          id: orderId,
          userId: 'customer-1',
          businessId: 'business-1',
          status: 'accepted',
        }),
      ),
    };
    const gateway = new AppGateway(
      {} as JwtService,
      orders as unknown as ClientProxy,
    );
    const emit = jest.fn();
    gateway.server = {
      to: jest.fn().mockReturnValue({ emit }),
    } as unknown as Server;
    const client = {
      data: {
        user: {
          sub: 'owner-1',
          roles: ['business'],
          businessIds: ['business-1'],
        },
      },
    };

    await gateway.handleOrderStatusChanged(
      { orderId, status: 'delivered' },
      client as unknown as Socket,
    );

    expect(emit).toHaveBeenCalledWith(
      'statusUpdated',
      expect.objectContaining({ orderId, status: 'accepted' }),
    );
  });
});
