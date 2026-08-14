import { StoryScheduleService } from './story-schedule.service';

describe('StoryScheduleService', () => {
  const service = new StoryScheduleService();
  const timezone = 'America/La_Paz';

  it('expires at the normal closing time', () => {
    const window = service.resolveWindow(
      [
        {
          id: 'monday',
          dayOfWeek: 1,
          openTime: '08:00',
          closeTime: '22:00',
          isOpen: true,
          timezone,
        },
      ],
      new Date('2026-07-20T23:00:00.000Z'), // Monday 19:00 Bolivia
    );

    expect(window?.isOpenNow).toBe(true);
    expect(window?.closesAt.toISOString()).toBe('2026-07-21T02:00:00.000Z');
  });

  it('keeps a schedule open when it crosses midnight', () => {
    const window = service.resolveWindow(
      [
        {
          id: 'night',
          dayOfWeek: 1,
          openTime: '18:00',
          closeTime: '02:00',
          isOpen: true,
          timezone,
        },
      ],
      new Date('2026-07-21T05:00:00.000Z'), // Tuesday 01:00 Bolivia
    );

    expect(window?.isOpenNow).toBe(true);
    expect(window?.closesAt.toISOString()).toBe('2026-07-21T06:00:00.000Z');
  });

  it('uses the branch schedule before the business fallback', () => {
    const selected = service.selectBranchSchedules(
      [
        {
          id: 'business',
          branchId: null,
          dayOfWeek: 1,
          openTime: '08:00',
          closeTime: '10:00',
          isOpen: true,
          timezone,
        },
        {
          id: 'branch',
          branchId: 'branch-1',
          dayOfWeek: 1,
          openTime: '08:00',
          closeTime: '20:00',
          isOpen: true,
          timezone,
        },
      ],
      'branch-1',
    );
    const window = service.resolveWindow(
      selected,
      new Date('2026-07-20T16:00:00.000Z'),
    );

    expect(selected).toHaveLength(1);
    expect(window?.schedule.id).toBe('branch');
    expect(window?.closesAt.toISOString()).toBe('2026-07-21T00:00:00.000Z');
  });

  it('does not expose an expired story even if its status was not refreshed yet', () => {
    expect(
      service.isStoryPubliclyActive(
        'active',
        new Date('2026-07-20T12:00:00.000Z'),
        new Date('2026-07-20T13:00:00.000Z'),
        new Date('2026-07-20T13:00:01.000Z'),
      ),
    ).toBe(false);
  });

  it('schedules a story for the next opening while the business is closed', () => {
    const window = service.resolveWindow(
      [
        {
          id: 'closed-monday',
          dayOfWeek: 1,
          isOpen: false,
          timezone,
        },
        {
          id: 'tuesday',
          dayOfWeek: 2,
          openTime: '09:00',
          closeTime: '18:00',
          isOpen: true,
          timezone,
        },
      ],
      new Date('2026-07-20T14:00:00.000Z'), // Monday 10:00 Bolivia
    );

    expect(window?.isOpenNow).toBe(false);
    expect(window?.startsAt.toISOString()).toBe('2026-07-21T13:00:00.000Z');
    expect(window?.closesAt.toISOString()).toBe('2026-07-21T22:00:00.000Z');
  });

  it('gives a story exactly 24 hours in a 24/7 business', () => {
    const now = new Date('2026-07-20T17:00:00.000Z');
    const window = service.resolveWindow(
      Array.from({ length: 7 }, (_, dayOfWeek) => ({
        id: `always-open-${dayOfWeek}`,
        dayOfWeek,
        isOpen: true,
        is24Hours: true,
        timezone,
      })),
      now,
    );

    expect(window?.isOpenNow).toBe(true);
    expect(window?.closesAt.getTime()).toBe(
      now.getTime() + 24 * 60 * 60 * 1000,
    );
  });

  it('lets a special closed date override the weekly schedule', () => {
    const window = service.resolveWindow(
      [
        {
          id: 'weekly',
          dayOfWeek: 1,
          openTime: '08:00',
          closeTime: '22:00',
          isOpen: true,
          timezone,
        },
        {
          id: 'exception',
          specialDate: '2026-07-20',
          isOpen: false,
          closedOverride: true,
          timezone,
        },
      ],
      new Date('2026-07-20T16:00:00.000Z'),
    );

    expect(window?.isOpenNow).toBe(false);
    expect(window?.startsAt.toISOString()).toBe('2026-07-27T12:00:00.000Z');
  });
});
