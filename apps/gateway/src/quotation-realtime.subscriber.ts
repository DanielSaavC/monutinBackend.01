import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { DataSource, QueryRunner } from 'typeorm';
import { AppGateway } from './app.gateway';
import { NotificationsService } from './notifications/notifications.service';

export const QUOTATION_REALTIME_CHANNEL = 'hamui_quotation_events';

type QuotationRealtimeEvent =
  | 'quotationPublished'
  | 'quotationOfferCreated'
  | 'quotationResponseUpdated'
  | 'quotationOfferAccepted'
  | 'quotationExpired'
  | 'quotationClosed';

interface QuotationRealtimeEnvelope {
  event: QuotationRealtimeEvent;
  eventId?: string | null;
  userId?: string | null;
  businessIds?: string[];
  admin?: boolean;
  payload: Record<string, unknown>;
}

interface PgNotification {
  channel?: string;
  payload?: string;
}

interface PgConnection {
  on(event: 'notification', listener: (message: PgNotification) => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  removeListener(
    event: 'notification',
    listener: (message: PgNotification) => void,
  ): void;
  removeListener(event: 'error', listener: (error: Error) => void): void;
}

const EVENTS = new Set<QuotationRealtimeEvent>([
  'quotationPublished',
  'quotationOfferCreated',
  'quotationResponseUpdated',
  'quotationOfferAccepted',
  'quotationExpired',
  'quotationClosed',
]);

/**
 * Holds one dedicated PostgreSQL connection for LISTEN/NOTIFY. Business state
 * remains the source of truth; a reconnect simply resumes future events and
 * clients reload the canonical request after every notification.
 */
@Injectable()
export class QuotationRealtimeSubscriber
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(QuotationRealtimeSubscriber.name);
  private runner?: QueryRunner;
  private connection?: PgConnection;
  private retryTimer?: NodeJS.Timeout;
  private connecting = false;
  private stopped = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly gateway: AppGateway,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit() {
    void this.connect();
  }

  async onModuleDestroy() {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    await this.release();
  }

  private async connect() {
    if (this.stopped || this.connecting || this.runner) return;
    this.connecting = true;
    try {
      const runner = this.dataSource.createQueryRunner();
      this.runner = runner;
      await runner.connect();
      const connection = (
        runner as QueryRunner & { databaseConnection: PgConnection }
      ).databaseConnection;
      this.connection = connection;
      connection.on('notification', this.onNotification);
      connection.on('error', this.onConnectionError);
      await runner.query(`LISTEN ${QUOTATION_REALTIME_CHANNEL}`);
      this.logger.log('Quotation realtime channel connected.');
    } catch (error) {
      this.logger.warn(
        `Quotation realtime channel unavailable: ${this.errorMessage(error)}`,
      );
      await this.release();
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  private readonly onNotification = (message: PgNotification) => {
    if (message.channel !== QUOTATION_REALTIME_CHANNEL || !message.payload) {
      return;
    }
    void this.processNotification(message.payload);
  };

  private async processNotification(rawPayload: string) {
    try {
      const parsed = JSON.parse(
        rawPayload,
      ) as Partial<QuotationRealtimeEnvelope>;
      if (!EVENTS.has(parsed.event as QuotationRealtimeEvent)) return;
      const payload =
        parsed.payload &&
        typeof parsed.payload === 'object' &&
        !Array.isArray(parsed.payload)
          ? parsed.payload
          : {};
      const envelope = {
        event: parsed.event as QuotationRealtimeEvent,
        eventId: this.safeEventId(parsed.eventId),
        userId: this.safeId(parsed.userId),
        businessIds: Array.isArray(parsed.businessIds)
          ? parsed.businessIds
              .map((value) => this.safeId(value))
              .filter((value): value is string => Boolean(value))
              .slice(0, 500)
          : [],
        admin: parsed.admin === true,
        payload,
      };
      const inserted = await this.notifications.ingestQuotation(envelope);
      if (inserted > 0) this.gateway.emitQuotationNotification(envelope);
    } catch (error) {
      this.logger.warn(
        `Ignored malformed quotation event: ${this.errorMessage(error)}`,
      );
    }
  }

  private readonly onConnectionError = (error: Error) => {
    if (this.stopped) return;
    this.logger.warn(`Quotation realtime connection lost: ${error.message}`);
    void this.release().finally(() => this.scheduleReconnect());
  };

  private scheduleReconnect() {
    if (this.stopped || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.connect();
    }, 5_000);
    this.retryTimer.unref?.();
  }

  private async release() {
    const runner = this.runner;
    const connection = this.connection;
    this.runner = undefined;
    this.connection = undefined;
    if (connection) {
      connection.removeListener('notification', this.onNotification);
      connection.removeListener('error', this.onConnectionError);
    }
    if (runner && !runner.isReleased) {
      try {
        await runner.release();
      } catch {
        // The pool already discarded a failed connection.
      }
    }
  }

  private safeId(value: unknown): string | undefined {
    const id = this.text(value);
    return id.length > 0 && id.length <= 128 ? id : undefined;
  }

  private safeEventId(value: unknown): string | undefined {
    const id = this.text(value);
    return id.length > 0 && id.length <= 200 ? id : undefined;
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

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
