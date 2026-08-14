import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ListNotificationsDto } from './dto/list-notifications.dto';
import type {
  NotificationAppType,
  NotificationDevicePlatform,
  RegisterNotificationDeviceDto,
} from './dto/register-notification-device.dto';
import { HAMUI_NOTIFICATION_SOUND } from './entities/notification.entity';

export interface QuotationNotificationEnvelope {
  event:
    | 'quotationPublished'
    | 'quotationOfferCreated'
    | 'quotationResponseUpdated'
    | 'quotationOfferAccepted'
    | 'quotationExpired'
    | 'quotationClosed';
  eventId?: string | null;
  userId?: string | null;
  businessIds?: string[];
  admin?: boolean;
  payload: Record<string, unknown>;
}

export interface NotificationView {
  id: string;
  eventId: string;
  recipientKey: string;
  recipientUserId: string | null;
  businessId: string | null;
  recipientRole: string | null;
  appType: string;
  type: string;
  title: string;
  body: string;
  resourceType: string | null;
  resourceId: string | null;
  route: string | null;
  payload: Record<string, unknown>;
  playSound: boolean;
  sound: typeof HAMUI_NOTIFICATION_SOUND | null;
  createdAt: string;
  readAt: string | null;
}

interface NotificationRow {
  id: string;
  eventId: string;
  recipientKey: string;
  recipientUserId: string | null;
  businessId: string | null;
  recipientRole: string | null;
  appType: string;
  type: string;
  title: string;
  body: string;
  resourceType: string | null;
  resourceId: string | null;
  route: string | null;
  payload: Record<string, unknown> | null;
  playSound: boolean;
  sound: typeof HAMUI_NOTIFICATION_SOUND | null;
  createdAt: Date | string;
  readAt: Date | string | null;
}

interface Audience {
  keys: string[];
  appType: NotificationAppType;
}

interface NotificationDeviceRow {
  id: string;
  appType: NotificationAppType;
  platform: NotificationDevicePlatform;
  createdAt: Date | string;
  updatedAt: Date | string;
}

interface NotificationDraft {
  recipientKey: string;
  recipientUserId: string | null;
  businessId: string | null;
  recipientRole: string | null;
  appType: Audience['appType'];
  title: string;
  body: string;
  route: string;
  playSound: boolean;
}

@Injectable()
export class NotificationsService {
  constructor(private readonly dataSource: DataSource) {}

  async list(user: Record<string, unknown>, query: ListNotificationsDto) {
    const audience = this.audience(user);
    const limit = Math.max(1, Math.min(100, Number(query.limit || 20)));
    const cursor = this.decodeCursor(query.cursor);
    const rows = await this.dataSource.query<NotificationRow[]>(
      `SELECT id, "eventId", "recipientKey", "recipientUserId", "businessId",
              "recipientRole", "appType", type, title, body, "resourceType",
              "resourceId", route, payload, "playSound", sound, "createdAt", "readAt"
       FROM notifications
       WHERE "recipientKey" = ANY($1::varchar[])
         AND "appType" = $2
         AND (
           $3::timestamptz IS NULL
           OR ("createdAt", id) < ($3::timestamptz, $4::uuid)
         )
       ORDER BY "createdAt" DESC, id DESC
       LIMIT $5`,
      [
        audience.keys,
        audience.appType,
        cursor?.createdAt ?? null,
        cursor?.id ?? null,
        limit + 1,
      ],
    );

    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const unreadCount = await this.countUnread(audience);
    const last = page.at(-1);
    return {
      items: page.map((row) => this.view(row)),
      nextCursor:
        hasMore && last
          ? this.encodeCursor(this.iso(last.createdAt), last.id)
          : null,
      unreadCount,
    };
  }

  async unreadCount(user: Record<string, unknown>) {
    const count = await this.countUnread(this.audience(user));
    return { unreadCount: count };
  }

  async markRead(user: Record<string, unknown>, id: string) {
    const audience = this.audience(user);
    const rows = await this.dataSource.query<NotificationRow[]>(
      `UPDATE notifications
       SET "readAt" = COALESCE("readAt", NOW())
       WHERE id = $1::uuid
         AND "recipientKey" = ANY($2::varchar[])
         AND "appType" = $3
       RETURNING id, "eventId", "recipientKey", "recipientUserId", "businessId",
                 "recipientRole", "appType", type, title, body, "resourceType",
                 "resourceId", route, payload, "playSound", sound, "createdAt", "readAt"`,
      [id, audience.keys, audience.appType],
    );
    if (!rows[0]) throw new NotFoundException('Notificación no encontrada.');
    return this.view(rows[0]);
  }

  async markAllRead(user: Record<string, unknown>) {
    const audience = this.audience(user);
    const rows = await this.dataSource.query<Array<{ id: string }>>(
      `UPDATE notifications
       SET "readAt" = NOW()
       WHERE "recipientKey" = ANY($1::varchar[])
         AND "appType" = $2
         AND "readAt" IS NULL
       RETURNING id`,
      [audience.keys, audience.appType],
    );
    return { updated: rows.length };
  }

  async remove(user: Record<string, unknown>, id: string) {
    const audience = this.audience(user);
    const rows = await this.dataSource.query<Array<{ id: string }>>(
      `DELETE FROM notifications
       WHERE id = $1::uuid
         AND "recipientKey" = ANY($2::varchar[])
         AND "appType" = $3
       RETURNING id`,
      [id, audience.keys, audience.appType],
    );
    if (!rows[0]) throw new NotFoundException('Notificación no encontrada.');
    return { deleted: true, id: rows[0].id };
  }

  async registerDevice(
    user: Record<string, unknown>,
    input: RegisterNotificationDeviceDto,
  ) {
    const audience = this.audience(user);
    if (input.appType !== audience.appType) {
      throw new ForbiddenException(
        'El dispositivo no pertenece a la aplicacion autenticada.',
      );
    }
    const userId = this.safeId(user.sub);
    if (!userId) {
      throw new ForbiddenException(
        'La cuenta no puede registrar dispositivos de notificaciones.',
      );
    }
    const token = this.deviceToken(input.token);
    const rows = await this.dataSource.query<NotificationDeviceRow[]>(
      `INSERT INTO notification_devices (
         "tokenHash", token, "userId", "appType", platform,
         "recipientKeys", active, "createdAt", "updatedAt"
       ) VALUES ($1, $2, $3, $4, $5, $6::varchar[], true, NOW(), NOW())
       ON CONFLICT ("tokenHash") DO UPDATE SET
         token = EXCLUDED.token,
         "userId" = EXCLUDED."userId",
         "appType" = EXCLUDED."appType",
         platform = EXCLUDED.platform,
         "recipientKeys" = EXCLUDED."recipientKeys",
         active = true,
         "updatedAt" = NOW()
       RETURNING id, "appType", platform, "createdAt", "updatedAt"`,
      [
        this.tokenHash(token),
        token,
        userId,
        audience.appType,
        input.platform,
        audience.keys,
      ],
    );
    if (!rows[0]) {
      throw new BadRequestException('No se pudo registrar el dispositivo.');
    }
    return this.deviceView(rows[0]);
  }

  async unregisterDevice(user: Record<string, unknown>, rawToken: string) {
    const audience = this.audience(user);
    const userId = this.safeId(user.sub);
    if (!userId) return { deleted: false };
    const token = this.deviceToken(rawToken);
    const rows = await this.dataSource.query<Array<{ id: string }>>(
      `DELETE FROM notification_devices
       WHERE "tokenHash" = $1
         AND "userId" = $2
         AND "appType" = $3
       RETURNING id`,
      [this.tokenHash(token), userId, audience.appType],
    );
    return { deleted: rows.length > 0 };
  }

  /**
   * Claims a persisted row before websocket delivery. The atomic NULL check is
   * the backend-side at-most-once gate for duplicate NOTIFY messages and for
   * multiple gateway listeners.
   */
  async claimRealtime(id: string): Promise<NotificationView | null> {
    if (!this.uuid(id)) return null;
    const rows = await this.dataSource.query<NotificationRow[]>(
      `UPDATE notifications
       SET "realtimeEmittedAt" = NOW()
       WHERE id = $1::uuid AND "realtimeEmittedAt" IS NULL
       RETURNING id, "eventId", "recipientKey", "recipientUserId", "businessId",
                 "recipientRole", "appType", type, title, body, "resourceType",
                 "resourceId", route, payload, "playSound", sound, "createdAt", "readAt"`,
      [id],
    );
    return rows[0] ? this.view(rows[0]) : null;
  }

  async claimPush(
    id: string,
    maximumAttempts: number,
    leaseSeconds: number,
    maximumAgeHours: number,
  ): Promise<NotificationView | null> {
    if (!this.uuid(id)) return null;
    const rows = await this.dataSource.query<NotificationRow[]>(
      `WITH candidate AS (
         SELECT id
         FROM notifications
         WHERE id = $1::uuid
           AND "pushDispatchedAt" IS NULL
           AND "createdAt" >= NOW() - ($2::int * INTERVAL '1 hour')
           AND "pushAttempts" < $3
           AND (
             "pushAttemptedAt" IS NULL
             OR "pushAttemptedAt" < NOW() - ($4::int * INTERVAL '1 second')
           )
         FOR UPDATE SKIP LOCKED
       )
       UPDATE notifications notification
       SET "pushAttemptedAt" = NOW(),
           "pushAttempts" = notification."pushAttempts" + 1
       FROM candidate
       WHERE notification.id = candidate.id
       RETURNING notification.id, notification."eventId",
                 notification."recipientKey", notification."recipientUserId",
                 notification."businessId", notification."recipientRole",
                 notification."appType", notification.type, notification.title,
                 notification.body, notification."resourceType",
                 notification."resourceId", notification.route,
                 notification.payload, notification."playSound",
                 notification.sound, notification."createdAt",
                 notification."readAt"`,
      [id, maximumAgeHours, maximumAttempts, leaseSeconds],
    );
    return rows[0] ? this.view(rows[0]) : null;
  }

  async claimPendingPushBatch(
    limit: number,
    maximumAttempts: number,
    leaseSeconds: number,
    maximumAgeHours: number,
  ): Promise<NotificationView[]> {
    const rows = await this.dataSource.query<NotificationRow[]>(
      `WITH candidates AS (
         SELECT id
         FROM notifications
         WHERE "pushDispatchedAt" IS NULL
           AND "createdAt" >= NOW() - ($1::int * INTERVAL '1 hour')
           AND "pushAttempts" < $2
           AND (
             "pushAttemptedAt" IS NULL
             OR "pushAttemptedAt" < NOW() - ($3::int * INTERVAL '1 second')
           )
         ORDER BY "createdAt" ASC, id ASC
         LIMIT $4
         FOR UPDATE SKIP LOCKED
       )
       UPDATE notifications notification
       SET "pushAttemptedAt" = NOW(),
           "pushAttempts" = notification."pushAttempts" + 1
       FROM candidates
       WHERE notification.id = candidates.id
       RETURNING notification.id, notification."eventId",
                 notification."recipientKey", notification."recipientUserId",
                 notification."businessId", notification."recipientRole",
                 notification."appType", notification.type, notification.title,
                 notification.body, notification."resourceType",
                 notification."resourceId", notification.route,
                 notification.payload, notification."playSound",
                 notification.sound, notification."createdAt",
                 notification."readAt"`,
      [maximumAgeHours, maximumAttempts, leaseSeconds, limit],
    );
    return rows.map((row) => this.view(row));
  }

  async markPushDispatched(id: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE notifications
       SET "pushDispatchedAt" = NOW()
       WHERE id = $1::uuid AND "pushDispatchedAt" IS NULL`,
      [id],
    );
  }

  async releasePushClaim(id: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE notifications
       SET "pushAttemptedAt" = NULL,
           "pushAttempts" = GREATEST("pushAttempts" - 1, 0)
       WHERE id = $1::uuid AND "pushDispatchedAt" IS NULL`,
      [id],
    );
  }

  /**
   * Converts a quotation domain event into one row per relevant recipient.
   * hamui_create_notification performs ON CONFLICT(eventId, recipientKey) and
   * publishes only rows that were actually inserted.
   */
  async ingestQuotation(input: QuotationNotificationEnvelope): Promise<number> {
    const eventId = this.quotationEventId(input);
    const resourceId = this.safeId(input.payload.requestId);
    if (!resourceId) return 0;
    const drafts = this.quotationDrafts(input, resourceId);
    const ids = await Promise.all(
      drafts.map(async (draft) => {
        const rows = await this.dataSource.query<Array<{ id: string | null }>>(
          `SELECT hamui_create_notification(
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
             $13::jsonb, $14, $15
           ) AS id`,
          [
            eventId,
            draft.recipientKey,
            draft.recipientUserId,
            draft.businessId,
            draft.recipientRole,
            draft.appType,
            input.event,
            draft.title,
            draft.body,
            'quotation',
            resourceId,
            draft.route,
            JSON.stringify(input.payload),
            draft.playSound,
            draft.playSound ? HAMUI_NOTIFICATION_SOUND : null,
          ],
        );
        return rows[0]?.id ?? null;
      }),
    );
    return ids.filter(Boolean).length;
  }

  private async countUnread(audience: Audience): Promise<number> {
    const rows = await this.dataSource.query<Array<{ count: number | string }>>(
      `SELECT COUNT(*)::int AS count
       FROM notifications
       WHERE "recipientKey" = ANY($1::varchar[])
         AND "appType" = $2
         AND "readAt" IS NULL`,
      [audience.keys, audience.appType],
    );
    return Number(rows[0]?.count ?? 0);
  }

  private quotationDrafts(
    input: QuotationNotificationEnvelope,
    requestId: string,
  ): NotificationDraft[] {
    const userId = this.safeId(input.userId);
    const businessIds = [
      ...new Set(
        (input.businessIds ?? [])
          .map((value) => this.safeId(value))
          .filter((value): value is string => Boolean(value)),
      ),
    ];
    const status = this.text(input.payload.status).toLowerCase();
    const drafts: NotificationDraft[] = [];

    const customer = (title: string, body: string, playSound: boolean) => {
      if (!userId) return;
      drafts.push({
        recipientKey: `user:${userId}`,
        recipientUserId: userId,
        businessId: null,
        recipientRole: 'user',
        appType: 'customer',
        title,
        body,
        route: `/quotation-requests/${encodeURIComponent(requestId)}`,
        playSound,
      });
    };
    const partners = (title: string, body: string, playSound: boolean) => {
      for (const businessId of businessIds) {
        drafts.push({
          recipientKey: `business:${businessId}`,
          recipientUserId: null,
          businessId,
          recipientRole: 'business',
          appType: 'partners',
          title,
          body,
          route: `/business-dashboard/requests?requestId=${encodeURIComponent(requestId)}&businessId=${encodeURIComponent(businessId)}`,
          playSound,
        });
      }
    };
    const admin = (title: string, body: string, playSound: boolean) => {
      if (!input.admin) return;
      drafts.push({
        recipientKey: 'role:admin',
        recipientUserId: null,
        businessId: null,
        recipientRole: 'admin',
        appType: 'admin',
        title,
        body,
        route: '/admin/uncovered-demand',
        playSound,
      });
    };

    switch (input.event) {
      case 'quotationPublished':
        partners(
          'Nueva solicitud de producto',
          'Hay una solicitud compatible con tu negocio.',
          true,
        );
        break;
      case 'quotationOfferCreated':
        customer(
          'Recibiste una nueva oferta',
          'Un negocio respondió a tu solicitud.',
          true,
        );
        break;
      case 'quotationResponseUpdated':
        customer(
          'Cambió una respuesta',
          'Revisa la actualización de tu solicitud.',
          true,
        );
        break;
      case 'quotationOfferAccepted':
        partners(
          'Tu oferta fue aceptada',
          'El cliente eligió tu oferta. Revisa el pedido.',
          true,
        );
        break;
      case 'quotationExpired':
        customer(
          'Tu solicitud venció',
          'La solicitud finalizó. Puedes publicarla nuevamente.',
          false,
        );
        partners(
          'Solicitud finalizada',
          'Una solicitud disponible ya venció.',
          false,
        );
        break;
      case 'quotationClosed':
        if (status.includes('unmatched') || status.includes('blocked')) {
          customer(
            'Actualización de tu solicitud',
            status.includes('blocked')
              ? 'La solicitud necesita revisión antes de publicarse.'
              : 'Todavía no encontramos un negocio compatible.',
            true,
          );
          admin(
            'Solicitud que requiere atención',
            'Una solicitud no pudo continuar automáticamente.',
            true,
          );
        } else {
          partners(
            'Solicitud cerrada',
            'La solicitud ya no admite nuevas respuestas.',
            false,
          );
        }
        break;
    }
    return drafts;
  }

  private quotationEventId(input: QuotationNotificationEnvelope): string {
    const supplied = this.text(input.eventId);
    if (supplied) return supplied.slice(0, 200);
    const payload = input.payload;
    const version = [
      payload.requestId,
      payload.offerId,
      payload.businessId,
      payload.orderId,
      payload.status,
      payload.responseType,
    ]
      .map((value) => this.text(value))
      .filter(Boolean)
      .join(':');
    return `quotation:${input.event}:${version || 'unknown'}`.slice(0, 200);
  }

  private audience(user: Record<string, unknown>): Audience {
    const roleClaims: unknown[] = Array.isArray(user.roles)
      ? user.roles
      : [user.role];
    const roles = new Set(
      roleClaims.map((value) => this.text(value)).filter(Boolean),
    );
    const audienceClaim = user.aud;
    const audienceClaims: unknown[] = Array.isArray(audienceClaim)
      ? audienceClaim
      : [];
    const rawAudience: unknown = Array.isArray(audienceClaim)
      ? audienceClaims.length === 1
        ? audienceClaims[0]
        : null
      : audienceClaim;
    const explicitAppType = this.text(user.appType);
    const appType = this.appType(explicitAppType || rawAudience, roles);
    const userId = this.safeId(user.sub);
    const businessIdClaims: unknown[] = Array.isArray(user.businessIds)
      ? user.businessIds
      : [];
    const businessIds = [
      ...new Set(
        [user.businessId, ...businessIdClaims]
          .map((value) => this.safeId(value))
          .filter((value): value is string => Boolean(value)),
      ),
    ];
    const keys: string[] = [];
    if (appType === 'customer' && roles.has('user') && userId) {
      keys.push(`user:${userId}`);
    } else if (appType === 'partners' && roles.has('business')) {
      keys.push(...businessIds.map((id) => `business:${id}`));
    } else if (appType === 'cashier' && roles.has('cashier')) {
      keys.push(...businessIds.map((id) => `cashier:${id}`));
    } else if (appType === 'delivery' && roles.has('delivery')) {
      const deliveryId = this.safeId(user.deliveryId);
      if (deliveryId) keys.push(`delivery:${deliveryId}`);
    } else if (appType === 'admin' && roles.has('admin')) {
      keys.push('role:admin');
    }
    if (!keys.length) {
      throw new ForbiddenException(
        'La cuenta no tiene un destinatario de notificaciones autorizado.',
      );
    }
    return { keys, appType };
  }

  private appType(value: unknown, roles: Set<string>): NotificationAppType {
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
    const normalized = aliases[this.text(value)];
    if (normalized) return normalized;
    const inferred = new Set<NotificationAppType>();
    if (roles.has('admin')) inferred.add('admin');
    if (roles.has('business') || roles.has('deliveryCompany')) {
      inferred.add('partners');
    }
    if (roles.has('cashier')) inferred.add('cashier');
    if (roles.has('delivery')) inferred.add('delivery');
    if (roles.has('user')) inferred.add('customer');
    if (inferred.size !== 1) {
      throw new ForbiddenException(
        'La cuenta multirrol requiere un appType explicito.',
      );
    }
    return [...inferred][0];
  }

  private view(row: NotificationRow): NotificationView {
    return {
      id: row.id,
      eventId: row.eventId,
      recipientKey: row.recipientKey,
      recipientUserId: row.recipientUserId,
      businessId: row.businessId,
      recipientRole: row.recipientRole,
      appType: row.appType,
      type: row.type,
      title: row.title,
      body: row.body,
      resourceType: row.resourceType,
      resourceId: row.resourceId,
      route: row.route,
      payload: row.payload ?? {},
      playSound: row.playSound === true,
      sound: row.playSound === true ? HAMUI_NOTIFICATION_SOUND : null,
      createdAt: this.iso(row.createdAt),
      readAt: row.readAt ? this.iso(row.readAt) : null,
    };
  }

  private deviceView(row: NotificationDeviceRow) {
    return {
      id: row.id,
      appType: row.appType,
      platform: row.platform,
      createdAt: this.iso(row.createdAt),
      updatedAt: this.iso(row.updatedAt),
    };
  }

  private decodeCursor(
    value?: string,
  ): { createdAt: string; id: string } | null {
    if (!value) return null;
    try {
      const parsed = JSON.parse(
        Buffer.from(value, 'base64url').toString('utf8'),
      ) as Record<string, unknown>;
      const createdAt = this.text(parsed.createdAt);
      const id = this.text(parsed.id);
      if (!this.uuid(id) || !Number.isFinite(Date.parse(createdAt))) {
        throw new Error('Invalid notification cursor');
      }
      return { createdAt: new Date(createdAt).toISOString(), id };
    } catch {
      throw new BadRequestException('Cursor de notificaciones no válido.');
    }
  }

  private encodeCursor(createdAt: string, id: string): string {
    return Buffer.from(JSON.stringify({ createdAt, id }), 'utf8').toString(
      'base64url',
    );
  }

  private safeId(value: unknown): string | null {
    const id = this.text(value);
    return id.length > 0 && id.length <= 128 ? id : null;
  }

  private deviceToken(value: unknown): string {
    const token = typeof value === 'string' ? value.trim() : '';
    if (token.length < 20 || token.length > 4_096 || /\s/.test(token)) {
      throw new BadRequestException('Token de dispositivo no valido.');
    }
    return token;
  }

  private tokenHash(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex');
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

  private uuid(value: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    );
  }

  private iso(value: Date | string): string {
    return value instanceof Date
      ? value.toISOString()
      : new Date(value).toISOString();
  }
}
