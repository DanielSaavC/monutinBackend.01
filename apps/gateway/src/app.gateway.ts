import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  MessageBody,
  ConnectedSocket,
  WsException,
} from '@nestjs/websockets';
import { Inject } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { Server, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import { firstValueFrom } from 'rxjs';
import type { NotificationView } from './notifications/notifications.service';

type NotificationAppType =
  | 'admin'
  | 'partners'
  | 'customer'
  | 'delivery'
  | 'cashier';

interface AuthorizedOrderView {
  id: string;
  status: string;
  userId: string | null;
  businessId: string | null;
  deliveryId: string | null;
}

@WebSocketGateway({
  cors: {
    origin: '*',
  },
})
export class AppGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;

  constructor(
    private readonly jwtService: JwtService,
    @Inject('ORDERS_SERVICE') private readonly ordersClient: ClientProxy,
  ) {}

  async handleConnection(client: Socket) {
    const rawAuth: unknown = client.handshake.auth;
    const token = this.text(this.record(rawAuth)?.token);
    if (!token) {
      client.disconnect(true);
      return;
    }
    try {
      const decoded: unknown = await this.jwtService.verifyAsync(token);
      const user = this.record(decoded);
      if (!user) throw new Error('Invalid socket token payload');
      (client.data as { user?: Record<string, unknown> }).user = user;
      const userId = this.text(user.sub);
      const claimedRoles = this.list(user.roles);
      const roles = claimedRoles.length
        ? claimedRoles
        : [user.role].filter(Boolean);
      const businessIds = [user.businessId, ...this.list(user.businessIds)]
        .map((value) => this.text(value))
        .filter(Boolean);

      const roleSet = new Set<string>(
        roles.map((value) => this.text(value)).filter(Boolean),
      );
      const appType = this.socketAppType(user, roleSet);
      const allowedRoles = this.rolesForApp(appType);

      // JWTs can legitimately contain more than one role. Socket rooms must
      // still be limited to the app audience selected at login; otherwise a
      // Customer connection could receive Partner quotation payloads before
      // the Flutter-side appType filter has a chance to reject them.
      if (appType === 'customer' && roleSet.has('user') && userId) {
        await client.join(`user_${userId}`);
      }
      for (const role of roleSet) {
        if (!allowedRoles.has(role)) continue;
        await client.join(`role_${role}`);
      }
      if (appType === 'partners' && roleSet.has('business')) {
        for (const businessId of new Set(businessIds)) {
          await client.join(`business_${businessId}`);
        }
      }
      if (appType === 'customer' && userId && roleSet.has('user')) {
        await client.join(`notification:user:${userId}`);
      }
      if (appType === 'partners' && roleSet.has('business')) {
        for (const businessId of new Set(businessIds)) {
          await client.join(`notification:business:${businessId}`);
        }
      }
      if (appType === 'cashier' && roleSet.has('cashier')) {
        for (const businessId of new Set(businessIds)) {
          await client.join(`notification:cashier:${businessId}`);
        }
      }
      const deliveryId = this.text(user.deliveryId);
      if (appType === 'delivery' && deliveryId && roleSet.has('delivery')) {
        await client.join(`notification:delivery:${deliveryId}`);
      }
      if (appType === 'admin' && roleSet.has('admin')) {
        await client.join('notification:role:admin');
      }
      console.log(`Client connected: ${client.id}`);
    } catch {
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket) {
    console.log(`Client disconnected: ${client.id}`);
  }

  private socketAppType(
    user: Record<string, unknown>,
    roles: Set<string>,
  ): NotificationAppType | null {
    const audiences = this.list(user.aud);
    const rawAudience = audiences.length ? audiences[0] : user.aud;
    const raw = this.text(user.appType ?? rawAudience);
    const aliases: Record<string, NotificationAppType> = {
      admin: 'admin',
      partners: 'partners',
      partner: 'partners',
      business: 'partners',
      customer: 'customer',
      user: 'customer',
      delivery: 'delivery',
      cashier: 'cashier',
    };
    if (aliases[raw]) return aliases[raw];

    // Compatibility for older single-role tokens that predate appType/aud.
    const inferred = new Set<NotificationAppType>();
    if (roles.has('admin')) inferred.add('admin');
    if (roles.has('business') || roles.has('deliveryCompany')) {
      inferred.add('partners');
    }
    if (roles.has('user')) inferred.add('customer');
    if (roles.has('delivery')) inferred.add('delivery');
    if (roles.has('cashier')) inferred.add('cashier');
    return inferred.size === 1 ? [...inferred][0] : null;
  }

  private rolesForApp(appType: NotificationAppType | null): Set<string> {
    const matrix: Record<NotificationAppType, string[]> = {
      admin: ['admin'],
      partners: ['business', 'deliveryCompany'],
      customer: ['user'],
      delivery: ['delivery'],
      cashier: ['cashier'],
    };
    return new Set(appType ? (matrix[appType] ?? []) : []);
  }

  emitOrderUpdated(order: unknown) {
    const id = this.text(this.record(order)?.id);
    if (!id) return;
    this.server.to(`order_${id}`).emit('orderUpdated', order);
  }

  emitDeliveryLocation(data: {
    orderId: string;
    deliveryId: string;
    latitude: number;
    longitude: number;
  }) {
    this.server.to(`order_${data.orderId}`).emit('locationUpdated', {
      orderId: data.orderId,
      driverId: data.deliveryId,
      latitude: data.latitude,
      longitude: data.longitude,
      timestamp: new Date().toISOString(),
    });
  }

  emitQuotationNotification(input: {
    event:
      | 'quotationPublished'
      | 'quotationOfferCreated'
      | 'quotationResponseUpdated'
      | 'quotationOfferAccepted'
      | 'quotationExpired'
      | 'quotationClosed';
    userId?: string | null;
    businessIds?: string[];
    admin?: boolean;
    eventId?: string | null;
    payload: Record<string, unknown>;
  }) {
    const rooms = new Set<string>();
    const userId = String(input.userId ?? '').trim();
    if (userId) rooms.add(`user_${userId}`);
    for (const businessId of input.businessIds ?? []) {
      const value = String(businessId ?? '').trim();
      if (value) rooms.add(`business_${value}`);
    }
    if (input.admin) rooms.add('role_admin');
    if (!rooms.size) return;

    const message = {
      type: input.event,
      eventId: input.eventId ?? undefined,
      ...input.payload,
      timestamp: new Date().toISOString(),
    };
    this.server.to([...rooms]).emit(input.event, message);
  }

  emitPersistentNotification(notification: NotificationView) {
    const recipientKey = String(notification?.recipientKey ?? '').trim();
    if (!this.safeNotificationRecipient(recipientKey)) return;
    this.server
      .to(`notification:${recipientKey}`)
      .emit('notification', notification);
  }

  @SubscribeMessage('joinOrder')
  async handleJoinOrder(
    @MessageBody() orderId: string,
    @ConnectedSocket() client: Socket,
  ) {
    const order = await this.authorizedOrder(client, orderId);
    await client.join(`order_${order.id}`);
    console.log(`Client ${client.id} joined room: order_${order.id}`);
    return { event: 'joined', room: `order_${order.id}` };
  }

  @SubscribeMessage('leaveOrder')
  async handleLeaveOrder(
    @MessageBody() orderId: string,
    @ConnectedSocket() client: Socket,
  ) {
    const order = await this.authorizedOrder(client, orderId);
    await client.leave(`order_${order.id}`);
    return { event: 'left', room: `order_${order.id}` };
  }

  @SubscribeMessage('orderStatusChanged')
  async handleOrderStatusChanged(
    @MessageBody() data: { orderId: string; status: string },
    @ConnectedSocket() client: Socket,
  ) {
    const order = await this.authorizedOrder(client, data.orderId, true);
    // This legacy socket event is notification-only. The canonical status is
    // always read from Orders; a client can never publish a supplied status.
    this.server.to(`order_${order.id}`).emit('statusUpdated', {
      orderId: order.id,
      status: order.status,
      timestamp: new Date().toISOString(),
    });
    console.log(`Status refreshed for order ${order.id}: ${order.status}`);
    return { event: 'statusUpdated', orderId: order.id, status: order.status };
  }

  private async authorizedOrder(
    client: Socket,
    rawOrderId: unknown,
    requireBusinessMutation = false,
  ): Promise<AuthorizedOrderView> {
    const orderId = this.text(rawOrderId);
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        orderId,
      )
    ) {
      throw new WsException('Pedido no válido.');
    }
    const socketData = client.data as { user?: unknown };
    const user = this.record(socketData.user);
    const authenticatedUserId = this.text(user?.sub);
    if (!user || !authenticatedUserId) {
      throw new WsException('No autenticado.');
    }

    let response: unknown;
    try {
      response = await firstValueFrom(
        this.ordersClient.send<unknown>({ cmd: 'get_order_by_id' }, orderId),
      );
    } catch {
      throw new WsException('No se pudo validar el pedido.');
    }
    const row = this.record(response);
    const resolvedId = this.text(row?.id);
    if (!row || !resolvedId) throw new WsException('Pedido no encontrado.');
    const order: AuthorizedOrderView = {
      id: resolvedId,
      status: this.text(row.status),
      userId: this.text(row.userId) || null,
      businessId: this.text(row.businessId) || null,
      deliveryId: this.text(row.deliveryId) || null,
    };

    const claimedRoles = this.list(user.roles);
    const roles: string[] = claimedRoles.length
      ? claimedRoles.map((value) => this.text(value)).filter(Boolean)
      : [this.text(user.role)].filter(Boolean);
    const businessIds = new Set(
      [user.businessId, ...this.list(user.businessIds)]
        .map((value) => this.text(value))
        .filter(Boolean),
    );
    const isAdmin = roles.includes('admin');
    const isBusinessParticipant =
      (roles.includes('business') || roles.includes('cashier')) &&
      Boolean(order.businessId && businessIds.has(order.businessId));
    const isParticipant =
      isAdmin ||
      isBusinessParticipant ||
      (roles.includes('user') && order.userId === authenticatedUserId) ||
      (roles.includes('delivery') &&
        Boolean(this.text(user.deliveryId)) &&
        order.deliveryId === this.text(user.deliveryId));

    if (
      !isParticipant ||
      (requireBusinessMutation && !isAdmin && !isBusinessParticipant)
    ) {
      throw new WsException('No puedes acceder a este pedido.');
    }
    return order;
  }

  private safeNotificationRecipient(value: string): boolean {
    if (value === 'role:admin') return true;
    return /^(user|business|cashier|delivery):[A-Za-z0-9_-]{1,128}$/.test(
      value,
    );
  }

  private record(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }

  private text(value: unknown): string {
    if (typeof value === 'string') return value.trim();
    if (
      typeof value === 'number' ||
      typeof value === 'bigint' ||
      typeof value === 'boolean'
    ) {
      return String(value).trim();
    }
    return '';
  }

  private list(value: unknown): unknown[] {
    return Array.isArray(value) ? (value as unknown[]) : [];
  }
}
