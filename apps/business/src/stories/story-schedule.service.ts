import { BadRequestException, Injectable } from '@nestjs/common';

export const DEFAULT_BUSINESS_TIMEZONE = 'America/La_Paz';
export const MAX_STORY_LIFETIME_MS = 24 * 60 * 60 * 1000;

export type StoryScheduleRow = {
  id?: string;
  businessId?: string;
  branchId?: string | null;
  dayOfWeek?: number | null;
  openTime?: string | null;
  closeTime?: string | null;
  isOpen?: boolean;
  is24Hours?: boolean;
  timezone?: string | null;
  specialDate?: string | null;
  closedOverride?: boolean;
};

export type StoryScheduleWindow = {
  startsAt: Date;
  closesAt: Date;
  isOpenNow: boolean;
  schedule: StoryScheduleRow;
  timezone: string;
  reference: Record<string, unknown>;
};

type LocalParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

@Injectable()
export class StoryScheduleService {
  selectBranchSchedules(
    rows: StoryScheduleRow[],
    branchId?: string | null,
  ): StoryScheduleRow[] {
    if (!branchId) return rows.filter((row) => !row.branchId);
    const branchRows = rows.filter((row) => row.branchId === branchId);
    return branchRows.length > 0
      ? branchRows
      : rows.filter((row) => !row.branchId);
  }

  resolveWindow(
    rows: StoryScheduleRow[],
    requestedAt: Date,
    fallbackTimezone = DEFAULT_BUSINESS_TIMEZONE,
  ): StoryScheduleWindow | null {
    if (rows.length === 0) return null;
    const timezone = this.validTimezone(
      rows.find((row) => row.timezone)?.timezone ?? fallbackTimezone,
    );
    const localNow = this.parts(requestedAt, timezone);
    const today = this.localDate(localNow);
    const candidates: Array<{
      startsAt: Date;
      closesAt: Date;
      schedule: StoryScheduleRow;
    }> = [];

    // The previous local date is required for schedules that close after
    // midnight. A year ahead also covers exceptional future opening dates.
    for (let offset = -1; offset <= 370; offset += 1) {
      const localDate = this.addLocalDays(today, offset);
      for (const schedule of this.rowsForLocalDate(rows, localDate)) {
        const interval = this.interval(schedule, localDate, timezone, rows);
        if (interval) candidates.push({ ...interval, schedule });
      }
    }

    candidates.sort(
      (left, right) => left.startsAt.getTime() - right.startsAt.getTime(),
    );
    const current = candidates
      .filter(
        (candidate) =>
          candidate.startsAt.getTime() <= requestedAt.getTime() &&
          candidate.closesAt.getTime() > requestedAt.getTime(),
      )
      .sort(
        (left, right) => left.closesAt.getTime() - right.closesAt.getTime(),
      )[0];
    if (current) {
      const scheduleClose = current.schedule.is24Hours
        ? this.continuousClose(candidates, current, requestedAt)
        : current.closesAt;
      const closesAt = new Date(
        Math.min(
          scheduleClose.getTime(),
          requestedAt.getTime() + MAX_STORY_LIFETIME_MS,
        ),
      );
      return this.window(
        requestedAt,
        closesAt,
        true,
        current.schedule,
        timezone,
      );
    }

    const next = candidates.find(
      (candidate) => candidate.startsAt.getTime() > requestedAt.getTime(),
    );
    if (!next) return null;
    const scheduleClose = next.schedule.is24Hours
      ? this.continuousClose(candidates, next, next.startsAt)
      : next.closesAt;
    const closesAt = new Date(
      Math.min(
        scheduleClose.getTime(),
        next.startsAt.getTime() + MAX_STORY_LIFETIME_MS,
      ),
    );
    return this.window(next.startsAt, closesAt, false, next.schedule, timezone);
  }

  isStoryPubliclyActive(
    status: string,
    publishedAt: Date | null,
    expiresAt: Date | null,
    now = new Date(),
  ): boolean {
    return (
      status === 'active' &&
      publishedAt !== null &&
      publishedAt.getTime() <= now.getTime() &&
      expiresAt !== null &&
      expiresAt.getTime() > now.getTime()
    );
  }

  assertScheduleRow(row: StoryScheduleRow): void {
    if (row.specialDate) this.assertDate(row.specialDate);
    if (row.dayOfWeek !== null && row.dayOfWeek !== undefined) {
      if (
        !Number.isInteger(row.dayOfWeek) ||
        row.dayOfWeek < 0 ||
        row.dayOfWeek > 6
      ) {
        throw new BadRequestException('dayOfWeek debe estar entre 0 y 6.');
      }
    } else if (!row.specialDate) {
      throw new BadRequestException(
        'Cada horario requiere dayOfWeek o specialDate.',
      );
    }
    this.validTimezone(row.timezone ?? DEFAULT_BUSINESS_TIMEZONE);
    if (row.isOpen !== false && !row.closedOverride && !row.is24Hours) {
      this.assertTime(row.openTime, 'openTime');
      this.assertTime(row.closeTime, 'closeTime');
      if (this.time(row.openTime!) === this.time(row.closeTime!)) {
        throw new BadRequestException(
          'Use is24Hours cuando apertura y cierre cubren 24 horas.',
        );
      }
    }
  }

  validTimezone(value: string): string {
    const timezone = String(value || DEFAULT_BUSINESS_TIMEZONE).trim();
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(
        new Date(),
      );
    } catch {
      throw new BadRequestException(`Zona horaria invalida: ${timezone}.`);
    }
    return timezone;
  }

  private rowsForLocalDate(
    rows: StoryScheduleRow[],
    localDate: string,
  ): StoryScheduleRow[] {
    const exceptional = rows.filter((row) => row.specialDate === localDate);
    if (exceptional.length > 0) return exceptional;
    const dayOfWeek = this.dayOfWeek(localDate);
    return rows.filter(
      (row) => !row.specialDate && row.dayOfWeek === dayOfWeek,
    );
  }

  private interval(
    schedule: StoryScheduleRow,
    localDate: string,
    timezone: string,
    allRows: StoryScheduleRow[],
  ): { startsAt: Date; closesAt: Date } | null {
    if (schedule.isOpen === false || schedule.closedOverride) return null;
    const openTime = schedule.is24Hours ? '00:00' : schedule.openTime;
    const closeTime = schedule.is24Hours ? '00:00' : schedule.closeTime;
    if (!openTime || !closeTime) return null;
    const startsAt = this.fromLocal(localDate, openTime, timezone);
    let closeDate = localDate;
    if (schedule.is24Hours || this.time(closeTime) <= this.time(openTime)) {
      closeDate = this.addLocalDays(localDate, 1);
    }
    // A special-date definition owns the whole local calendar date. It also
    // cuts a weekly interval that started the previous evening.
    const hasNextDateOverride =
      closeDate !== localDate &&
      allRows.some((row) => row.specialDate === closeDate);
    const closesAt = this.fromLocal(
      closeDate,
      hasNextDateOverride ? '00:00' : closeTime,
      timezone,
    );
    return { startsAt, closesAt };
  }

  private continuousClose(
    candidates: Array<{
      startsAt: Date;
      closesAt: Date;
      schedule: StoryScheduleRow;
    }>,
    initial: { startsAt: Date; closesAt: Date; schedule: StoryScheduleRow },
    from: Date,
  ): Date {
    let closesAt = initial.closesAt;
    const maximum = from.getTime() + MAX_STORY_LIFETIME_MS;
    for (const candidate of candidates) {
      if (candidate.startsAt.getTime() > closesAt.getTime()) break;
      if (
        candidate.closesAt.getTime() > closesAt.getTime() &&
        candidate.startsAt.getTime() <= closesAt.getTime()
      ) {
        closesAt = candidate.closesAt;
      }
      if (closesAt.getTime() >= maximum) break;
    }
    return closesAt;
  }

  private window(
    startsAt: Date,
    closesAt: Date,
    isOpenNow: boolean,
    schedule: StoryScheduleRow,
    timezone: string,
  ): StoryScheduleWindow {
    return {
      startsAt,
      closesAt,
      isOpenNow,
      schedule,
      timezone,
      reference: {
        scheduleId: schedule.id ?? null,
        businessId: schedule.businessId ?? null,
        branchId: schedule.branchId ?? null,
        dayOfWeek: schedule.dayOfWeek ?? null,
        specialDate: schedule.specialDate ?? null,
        timezone,
        is24Hours: Boolean(schedule.is24Hours),
        openTime: schedule.openTime ?? null,
        closeTime: schedule.closeTime ?? null,
        opensAt: startsAt.toISOString(),
        closesAt: closesAt.toISOString(),
      },
    };
  }

  private parts(date: Date, timezone: string): LocalParts {
    const values: Record<string, number> = {};
    for (const part of new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date)) {
      if (part.type !== 'literal') values[part.type] = Number(part.value);
    }
    return {
      year: values.year,
      month: values.month,
      day: values.day,
      hour: values.hour,
      minute: values.minute,
      second: values.second,
    };
  }

  private fromLocal(localDate: string, time: string, timezone: string): Date {
    const [year, month, day] = localDate.split('-').map(Number);
    const [hour, minute, second = 0] = time.split(':').map(Number);
    const wanted = Date.UTC(year, month - 1, day, hour, minute, second);
    let candidate = wanted;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const actual = this.parts(new Date(candidate), timezone);
      const actualAsUtc = Date.UTC(
        actual.year,
        actual.month - 1,
        actual.day,
        actual.hour,
        actual.minute,
        actual.second,
      );
      const correction = wanted - actualAsUtc;
      candidate += correction;
      if (correction === 0) break;
    }
    return new Date(candidate);
  }

  private localDate(parts: LocalParts): string {
    return `${parts.year}-${this.two(parts.month)}-${this.two(parts.day)}`;
  }

  private addLocalDays(localDate: string, days: number): string {
    const [year, month, day] = localDate.split('-').map(Number);
    const result = new Date(Date.UTC(year, month - 1, day + days));
    return `${result.getUTCFullYear()}-${this.two(result.getUTCMonth() + 1)}-${this.two(result.getUTCDate())}`;
  }

  private dayOfWeek(localDate: string): number {
    const [year, month, day] = localDate.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  }

  private time(value: string): number {
    const [hour, minute, second = 0] = value.split(':').map(Number);
    return hour * 3600 + minute * 60 + second;
  }

  private assertTime(value: string | null | undefined, field: string): void {
    if (!value || !/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value)) {
      throw new BadRequestException(`${field} debe usar formato HH:mm.`);
    }
  }

  private assertDate(value: string): void {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new BadRequestException(
        'specialDate debe usar formato YYYY-MM-DD.',
      );
    }
    const [year, month, day] = value.split('-').map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (
      parsed.getUTCFullYear() !== year ||
      parsed.getUTCMonth() + 1 !== month ||
      parsed.getUTCDate() !== day
    ) {
      throw new BadRequestException('specialDate no es una fecha valida.');
    }
  }

  private two(value: number): string {
    return String(value).padStart(2, '0');
  }
}
