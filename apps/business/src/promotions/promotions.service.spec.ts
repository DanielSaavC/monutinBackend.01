import { ForbiddenException } from '@nestjs/common';
import { Repository } from 'typeorm';
import {
  Promotion,
  PromotionBranch,
  PromotionCondition,
  PromotionProduct,
  PromotionStatus,
  PromotionUsage,
} from './entities/promotion.entity';
import { PromotionsService } from './promotions.service';

type VisibilityPromotion = {
  status: PromotionStatus;
  startsAt: Date;
  endsAt: Date;
  stock: number | null;
  useLimit: number | null;
  daysOfWeek?: number[];
  dailyStartTime?: string | null;
  dailyEndTime?: string | null;
  business: { isActive: boolean; isApproved: boolean };
};

type PromotionsInternals = {
  assertActorBusiness(
    actor: { actorId: string; businessIds: string[] },
    businessId: string,
  ): void;
  isPubliclyActive(
    promotion: VisibilityPromotion,
    usageCount?: number,
    now?: Date,
  ): boolean;
  assertDailyWindow(start: string | null, end: string | null): void;
  normalizeCondition(input: {
    key: string;
    operator: string;
    value: unknown;
  }): unknown;
  publicScheduleFilter(now: Date): {
    sql: string;
    parameters: {
      scheduleCurrentDay: string;
      schedulePreviousDay: string;
      scheduleLocalTime: string;
    };
  };
};

describe('PromotionsService security and visibility', () => {
  const service = new PromotionsService(
    {} as Repository<Promotion>,
    {} as Repository<PromotionProduct>,
    {} as Repository<PromotionBranch>,
    {} as Repository<PromotionCondition>,
    {} as Repository<PromotionUsage>,
  );
  const internals = service as unknown as PromotionsInternals;
  const ownBusinessId = '11111111-1111-4111-8111-111111111111';
  const foreignBusinessId = '22222222-2222-4222-8222-222222222222';

  it('prevents a partner from administering another business promotion', () => {
    expect(() =>
      internals.assertActorBusiness(
        { actorId: 'partner-1', businessIds: [ownBusinessId] },
        foreignBusinessId,
      ),
    ).toThrow(ForbiddenException);
  });

  it('shows an active in-stock promotion and hides an expired one', () => {
    const active = {
      status: PromotionStatus.ACTIVE,
      startsAt: new Date(Date.now() - 60_000),
      endsAt: new Date(Date.now() + 60_000),
      stock: 2,
      useLimit: 10,
      business: { isActive: true, isApproved: true },
    };
    const expired = { ...active, endsAt: new Date(Date.now() - 1) };

    expect(internals.isPubliclyActive(active, 0)).toBe(true);
    expect(internals.isPubliclyActive(expired, 0)).toBe(false);
    expect(internals.isPubliclyActive(active, 10)).toBe(false);
  });

  it('rejects conditions without a backend evaluator', () => {
    expect(() =>
      internals.normalizeCondition({
        key: 'client_supplied_price',
        operator: 'eq',
        value: 1,
      }),
    ).toThrow('no tiene un evaluador seguro');
  });

  it('builds the public-list filter in PROMOTION_TIMEZONE for overnight windows', () => {
    // 2026-07-21 01:30 in Bolivia: the active commercial day is Monday.
    const filter = internals.publicScheduleFilter(
      new Date('2026-07-21T05:30:00.000Z'),
    );

    expect(filter.parameters).toEqual({
      scheduleCurrentDay: '[2]',
      schedulePreviousDay: '[1]',
      scheduleLocalTime: '01:30:00',
    });
    expect(filter.sql).toContain(
      'promotion."dailyStartTime" > promotion."dailyEndTime"',
    );
    expect(filter.sql).toContain('CAST(:schedulePreviousDay AS jsonb)');
  });

  it('hides public detail outside its schedule and keeps an overnight window on the previous business day', () => {
    const now = new Date('2026-07-21T05:30:00.000Z');
    const active = {
      status: PromotionStatus.ACTIVE,
      startsAt: new Date('2026-07-01T00:00:00.000Z'),
      endsAt: new Date('2026-08-01T00:00:00.000Z'),
      stock: 2,
      useLimit: 10,
      daysOfWeek: [1],
      dailyStartTime: '22:00:00',
      dailyEndTime: '02:00:00',
      business: { isActive: true, isApproved: true },
    };

    expect(internals.isPubliclyActive(active, 0, now)).toBe(true);
    expect(
      internals.isPubliclyActive({ ...active, daysOfWeek: [2] }, 0, now),
    ).toBe(false);
    expect(
      internals.isPubliclyActive(
        {
          ...active,
          daysOfWeek: [2],
          dailyStartTime: '08:00:00',
          dailyEndTime: '18:00:00',
        },
        0,
        now,
      ),
    ).toBe(false);
  });

  it('rejects equal daily start and end times', () => {
    expect(() => internals.assertDailyWindow('08:00:00', '08:00:00')).toThrow(
      'no pueden ser iguales',
    );
  });
});
