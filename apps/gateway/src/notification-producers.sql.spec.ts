import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DataSource } from 'typeorm';
import {
  DeliveryCompany,
  DeliveryDriver,
} from '../../delivery/src/entities/delivery.entity';

class MetadataDataSource extends DataSource {
  buildForTest(): Promise<void> {
    return this.buildMetadatas();
  }
}

describe('persisted notification producer migration', () => {
  const sql = readFileSync(
    resolve(process.cwd(), 'scripts/20260721_notification_producers.sql'),
    'utf8',
  );
  const compactSql = sql.replace(/\s+/g, ' ');

  it('notifies only operational deliveries in the confirmed order zone', () => {
    expect(compactSql).toContain(`NEW."actionType" = 'BUSINESS_CONFIRMED'`);
    expect(compactSql).toContain(`d."isAvailable" = true`);
    expect(compactSql).toContain(`d."isVerified" = true`);
    expect(compactSql).toContain(`d."isConnected" = true`);
    expect(compactSql).toContain(`d."isBlocked" = false`);
    expect(compactSql).toContain(
      'hamui_normalize_zone(COALESCE(c.zone, d.zone)) =',
    );
    expect(compactSql).toContain(
      `'order:' || v_order.id::text || ':delivery_available'`,
    );
    expect(compactSql).toContain(`'delivery:' || v_driver.delivery_id`);
  });

  it('uses the same event id for availability catch-up after reconnecting', () => {
    expect(compactSql).toContain(
      'CREATE TRIGGER trg_hamui_delivery_availability_catchup',
    );
    expect(compactSql).toContain(`OLD."isAvailable" IS DISTINCT FROM true`);
    expect(compactSql).toContain(`OLD."isConnected" IS DISTINCT FROM true`);
    expect(
      compactSql.match(/:delivery_available'/g)?.length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('targets the actual TypeORM-generated delivery company join column', async () => {
    const source = new MetadataDataSource({
      type: 'postgres',
      entities: [DeliveryCompany, DeliveryDriver],
    });
    await source.buildForTest();

    const companyColumn = source
      .getMetadata(DeliveryDriver)
      .columns.find(
        (column) => column.relationMetadata?.propertyName === 'company',
      );

    expect(companyColumn?.databaseName).toBe('companyId');
    expect(compactSql).toContain(`d."companyId"`);
  });

  it('persists only a deduplicated threshold crossing, not GPS order events', () => {
    expect(compactSql).toContain(
      `AFTER UPDATE OF "deliveryLatitude", "deliveryLongitude" ON orders`,
    );
    expect(compactSql).toContain('hamui_distance_km(');
    expect(compactSql).toContain(':delivery_near_customer');
    expect(compactSql).toContain(':delivery_near_business');
    expect(compactSql).toContain('AND NOT EXISTS (');
    expect(compactSql).not.toContain('INSERT INTO order_events');
  });

  it('creates admin alerts only for canonical pending and critical states', () => {
    expect(compactSql).toContain(`WHEN (NEW."isApproved" = false)`);
    expect(compactSql).toContain(
      `OLD."isApproved" IS DISTINCT FROM NEW."isApproved"`,
    );
    expect(compactSql).toContain(`NEW."workflowStatus"::text = 'en_disputa'`);
    for (const status of [
      'monto_incorrecto',
      'comprobante_falso',
      'duplicado',
      'reembolso_pendiente',
    ]) {
      expect(compactSql).toContain(`'${status}'`);
    }
    expect(compactSql).not.toContain('complaint_created');
    expect(compactSql).not.toContain('category_requested');
  });

  it('uses one locked bounded expiry sweep with silent anti-spam warnings', () => {
    expect(compactSql).toContain('hamui_sweep_expiring_notifications');
    expect(compactSql).toContain('pg_try_advisory_xact_lock');
    expect(compactSql).toContain(
      'v_batch_size integer := LEAST(500, GREATEST(1, p_batch_size))',
    );
    expect(compactSql).toContain(`'promotion.expiring'`);
    expect(compactSql).toContain(`'story.expiring'`);
    expect(compactSql).toContain('AND NOT EXISTS (');
    expect(compactSql).toContain(`'/business-dashboard/promotions/'`);
    expect(compactSql).toContain(`'/business-dashboard/stories/'`);
  });
});
