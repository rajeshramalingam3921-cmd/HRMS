import type { DB } from '../db/index.js';

/** Date helpers over 'YYYY-MM-DD' strings, computed in UTC so no timezone shifts. */
export const toDate = (s: string) => new Date(`${s}T00:00:00Z`);
export const fmt = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (s: string, n: number) => fmt(new Date(toDate(s).getTime() + n * 86400_000));
export const weekday = (s: string) => toDate(s).getUTCDay();

export function* eachDate(from: string, to: string) {
  for (let d = from; d <= to; d = addDays(d, 1)) yield d;
}

/** Local date and minutes-since-midnight in the company's timezone. */
export function localParts(tz: string, at = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}

/** Converts a local wall-clock date + 'HH:MM' in a timezone to an absolute instant. */
export function zonedToUtc(tz: string, date: string, hhmm: string): Date {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  const guess = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)), h, m);
  // Find the offset of the zone at that moment and correct (two passes handle DST edges).
  let t = guess;
  for (let i = 0; i < 2; i++) {
    const p = localParts(tz, new Date(t));
    const asUtc = Date.UTC(Number(p.date.slice(0, 4)), Number(p.date.slice(5, 7)) - 1, Number(p.date.slice(8, 10)), Math.floor(p.minutes / 60), p.minutes % 60);
    t += guess - asUtc;
  }
  return new Date(t);
}

export const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.slice(0, 5).split(':').map(Number) as [number, number];
  return h * 60 + m;
};

export interface WorkCalendar {
  timezone: string;
  weeklyOffs: Set<number>;
  holidays: Map<string, string>;
}

/** Holidays that apply to everyone, plus those for the employee's branch. */
export async function loadCalendar(db: DB, companyId: string, from: string, to: string, branchId: string | null): Promise<WorkCalendar> {
  const company = await db.selectFrom('companies').select(['timezone', 'weekly_off_days']).where('id', '=', companyId).executeTakeFirstOrThrow();
  let q = db.selectFrom('holidays').select(['date', 'name']).where('company_id', '=', companyId)
    .where('date', '>=', from).where('date', '<=', to).where('is_optional', '=', false);
  q = branchId ? q.where((eb) => eb.or([eb('branch_id', 'is', null), eb('branch_id', '=', branchId)])) : q.where('branch_id', 'is', null);
  const rows = await q.execute();
  return { timezone: company.timezone, weeklyOffs: new Set(company.weekly_off_days), holidays: new Map(rows.map((r) => [r.date, r.name])) };
}

export function nonWorkingReason(cal: WorkCalendar, date: string): string | null {
  if (cal.holidays.has(date)) return cal.holidays.get(date)!;
  if (cal.weeklyOffs.has(weekday(date))) return 'Weekly off';
  return null;
}

/** Working days in a range (holidays and weekly offs excluded). Half day counts 0.5. */
export function countLeaveDays(cal: WorkCalendar, start: string, end: string, halfDay: string | null | undefined) {
  const excluded: { date: string; reason: string }[] = [];
  let days = 0;
  for (const d of eachDate(start, end)) {
    const reason = nonWorkingReason(cal, d);
    if (reason) excluded.push({ date: d, reason });
    else days += 1;
  }
  if (halfDay && days > 0) days = 0.5;
  return { days, excluded };
}
