import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { DataSource, QueryRunner } from 'typeorm';
import { AppGateway } from '../app.gateway';
import { NotificationsService } from './notifications.service';
import { NotificationPushWorkerService } from './push/notification-push-worker.service';

export const NOTIFICATION_REALTIME_CHANNEL = 'hamui_notification_events';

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

/**
 * One LISTEN connection receives IDs from the transactional notification
 * outbox. claimRealtime is an atomic, persistent at-most-once delivery gate;
 * clients recover missed rows through the paginated REST endpoint.
 */
@Injectable()
export class NotificationRealtimeSubscriber
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(NotificationRealtimeSubscriber.name);
  private runner?: QueryRunner;
  private connection?: PgConnection;
  private retryTimer?: NodeJS.Timeout;
  private connecting = false;
  private stopped = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly notifications: NotificationsService,
    private readonly gateway: AppGateway,
    private readonly push: NotificationPushWorkerService,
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
      await runner.query(`LISTEN ${NOTIFICATION_REALTIME_CHANNEL}`);
      this.logger.log('Notification realtime channel connected.');
    } catch (error) {
      this.logger.warn(
        `Notification realtime channel unavailable: ${this.message(error)}`,
      );
      await this.release();
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  private readonly onNotification = (message: PgNotification) => {
    if (message.channel !== NOTIFICATION_REALTIME_CHANNEL || !message.payload) {
      return;
    }
    void this.deliver(message.payload);
  };

  private async deliver(rawPayload: string) {
    try {
      const payload = JSON.parse(rawPayload) as Record<string, unknown>;
      const notificationId =
        typeof payload.notificationId === 'string'
          ? payload.notificationId.trim()
          : '';
      if (!this.uuid(notificationId)) return;
      const notification =
        await this.notifications.claimRealtime(notificationId);
      if (notification) {
        this.gateway.emitPersistentNotification(notification);
        await this.push.deliver(notification);
      }
    } catch (error) {
      this.logger.warn(`Ignored notification event: ${this.message(error)}`);
    }
  }

  private readonly onConnectionError = (error: Error) => {
    if (this.stopped) return;
    this.logger.warn(`Notification realtime connection lost: ${error.message}`);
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
        // The pool can discard a failed connection before Nest shuts down.
      }
    }
  }

  private uuid(value: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    );
  }

  private message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
