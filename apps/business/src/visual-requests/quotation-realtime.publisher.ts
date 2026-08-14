import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';

export const QUOTATION_REALTIME_CHANNEL = 'hamui_quotation_events';

export type QuotationRealtimeEvent =
  | 'quotationPublished'
  | 'quotationOfferCreated'
  | 'quotationResponseUpdated'
  | 'quotationOfferAccepted'
  | 'quotationExpired'
  | 'quotationClosed';

export interface QuotationRealtimeEnvelope {
  event: QuotationRealtimeEvent;
  eventId?: string | null;
  userId?: string | null;
  businessIds?: string[];
  admin?: boolean;
  payload: Record<string, unknown>;
}

/**
 * Publishes only small routing envelopes. PostgreSQL state remains canonical,
 * and clients reload the authorized REST/RPC view after receiving an event.
 */
@Injectable()
export class QuotationRealtimePublisher {
  private readonly logger = new Logger(QuotationRealtimePublisher.name);

  constructor(private readonly dataSource: DataSource) {}

  async publish(input: QuotationRealtimeEnvelope): Promise<void> {
    const envelope: QuotationRealtimeEnvelope = {
      event: input.event,
      eventId: this.safeEventId(input.eventId),
      userId: this.safeId(input.userId),
      businessIds: [
        ...new Set(
          (input.businessIds ?? [])
            .map((value) => this.safeId(value))
            .filter((value): value is string => Boolean(value)),
        ),
      ].slice(0, 500),
      admin: input.admin === true,
      payload: this.safePayload(input.payload),
    };
    if (!envelope.userId && !envelope.businessIds?.length && !envelope.admin) {
      return;
    }
    const serialized = JSON.stringify(envelope);
    if (Buffer.byteLength(serialized, 'utf8') > 7_500) {
      this.logger.warn('Quotation realtime envelope exceeded the safe limit.');
      return;
    }
    try {
      await this.dataSource.query('SELECT pg_notify($1, $2)', [
        QUOTATION_REALTIME_CHANNEL,
        serialized,
      ]);
    } catch (error) {
      // A realtime failure must never roll back an already committed request.
      this.logger.warn(
        `Quotation realtime publish failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private safeId(value: unknown): string | undefined {
    const id = String(value ?? '').trim();
    return id.length > 0 && id.length <= 128 ? id : undefined;
  }

  private safeEventId(value: unknown): string | undefined {
    const id = String(value ?? '').trim();
    return id.length > 0 && id.length <= 200 ? id : undefined;
  }

  private safePayload(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const allowed = [
      'requestId',
      'offerId',
      'businessId',
      'orderId',
      'status',
      'responseType',
      'recipientCount',
    ];
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => allowed.includes(key))
        .map(([key, item]) => [key, this.scalar(item)]),
    );
  }

  private scalar(value: unknown): string | number | boolean | null {
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value === null
    ) {
      return value;
    }
    return String(value ?? '').slice(0, 256);
  }
}
