import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NotificationView } from '../notifications.service';
import { NotificationsService } from '../notifications.service';
import { PUSH_DISPATCHER, type PushDispatcher } from './push-dispatcher';

@Injectable()
export class NotificationPushWorkerService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(NotificationPushWorkerService.name);
  private timer?: NodeJS.Timeout;
  private recovering = false;
  private stopped = false;

  constructor(
    private readonly config: ConfigService,
    private readonly notifications: NotificationsService,
    @Inject(PUSH_DISPATCHER)
    private readonly push: PushDispatcher,
  ) {}

  onModuleInit(): void {
    void this.recover();
    this.timer = setInterval(
      () => void this.recover(),
      this.integer('PUSH_RECOVERY_INTERVAL_MS', 60_000, 10_000, 600_000),
    );
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
  }

  async deliver(notification: NotificationView): Promise<void> {
    const claimed = await this.notifications.claimPush(
      notification.id,
      this.maximumAttempts(),
      this.leaseSeconds(),
      this.maximumAgeHours(),
    );
    if (claimed) await this.dispatchClaimed(claimed);
  }

  private async recover(): Promise<void> {
    if (this.stopped || this.recovering) return;
    this.recovering = true;
    try {
      const batch = await this.notifications.claimPendingPushBatch(
        this.integer('PUSH_RECOVERY_BATCH_SIZE', 50, 1, 200),
        this.maximumAttempts(),
        this.leaseSeconds(),
        this.maximumAgeHours(),
      );
      const concurrency = this.integer('PUSH_RECOVERY_CONCURRENCY', 5, 1, 20);
      for (let index = 0; index < batch.length; index += concurrency) {
        await Promise.all(
          batch
            .slice(index, index + concurrency)
            .map((notification) => this.dispatchClaimed(notification)),
        );
      }
    } catch (error) {
      this.logger.warn(`Push recovery failed: ${this.message(error)}`);
    } finally {
      this.recovering = false;
    }
  }

  private async dispatchClaimed(notification: NotificationView): Promise<void> {
    try {
      const result = await this.push.dispatch(notification);
      if (!result.configured) {
        await this.notifications.releasePushClaim(notification.id);
        return;
      }
      if (result.failed === 0) {
        await this.notifications.markPushDispatched(notification.id);
      } else {
        this.logger.warn(
          `Push ${notification.id} has ${result.failed} retryable delivery failures.`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Push ${notification.id} could not be dispatched: ${this.message(error)}`,
      );
    }
  }

  private maximumAttempts(): number {
    return this.integer('PUSH_MAX_ATTEMPTS', 5, 1, 20);
  }

  private leaseSeconds(): number {
    return this.integer('PUSH_LEASE_SECONDS', 120, 30, 3_600);
  }

  private maximumAgeHours(): number {
    return this.integer('PUSH_RECOVERY_MAX_AGE_HOURS', 24, 1, 168);
  }

  private integer(
    key: string,
    fallback: number,
    minimum: number,
    maximum: number,
  ): number {
    const parsed = Number(this.config.get<string | number>(key) ?? fallback);
    if (!Number.isInteger(parsed)) return fallback;
    return Math.max(minimum, Math.min(maximum, parsed));
  }

  private message(error: unknown): string {
    return error instanceof Error ? error.message : 'Unknown push error';
  }
}
