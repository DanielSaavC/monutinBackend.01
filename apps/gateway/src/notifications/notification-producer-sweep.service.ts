import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';

interface SweepRow {
  inserted: number | string;
}

@Injectable()
export class NotificationProducerSweepService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(NotificationProducerSweepService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private stopped = false;
  private failureLogged = false;

  constructor(
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    void this.sweep();
    this.timer = setInterval(
      () => void this.sweep(),
      this.integer(
        'NOTIFICATION_PRODUCER_SWEEP_INTERVAL_MS',
        60_000,
        10_000,
        600_000,
      ),
    );
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
  }

  private async sweep(): Promise<void> {
    if (this.stopped || this.running) return;
    this.running = true;
    try {
      const rows = await this.dataSource.query<SweepRow[]>(
        `SELECT hamui_sweep_expiring_notifications($1, $2) AS inserted`,
        [
          this.integer('NOTIFICATION_EXPIRY_WARNING_MINUTES', 60, 5, 1_440),
          this.integer('NOTIFICATION_PRODUCER_SWEEP_BATCH_SIZE', 100, 1, 500),
        ],
      );
      const inserted = Number(rows[0]?.inserted ?? 0);
      if (inserted > 0) {
        this.logger.log(`Persisted ${inserted} expiry warning notifications.`);
      }
      this.failureLogged = false;
    } catch (error) {
      if (!this.failureLogged) {
        this.failureLogged = true;
        this.logger.warn(
          `Notification producer sweep unavailable: ${this.message(error)}`,
        );
      }
    } finally {
      this.running = false;
    }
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
    return error instanceof Error ? error.message : 'Unknown sweep error';
  }
}
