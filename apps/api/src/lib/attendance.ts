import type { AttendanceDay, DayStatus } from '@peopleos/shared';
import type { DB } from '../db/index.js';
import { eachDate, loadCalendar, localParts, minutesOf, nonWorkingReason } from './calendar.js';

export interface ShiftRule {
  startTime: string; endTime: string; graceMinutes: number; halfDayMinutes: number; fullDayMinutes: number;
}
const DEFAULT_RULE: ShiftRule = { startTime: '09:00', endTime: '18:00', graceMinutes: 0, halfDayMinutes: 240, fullDayMinutes: 480 };

export async function shiftFor(db: DB, companyId: string, shiftId: string | null) {
  let q = db.selectFrom('shifts').selectAll().where('company_id', '=', companyId);
  q = shiftId ? q.where('id', '=', shiftId) : q.where('is_default', '=', true);
  return (await q.executeTakeFirst()) ?? null;
}

export function ruleOf(s: Awaited<ReturnType<typeof shiftFor>>): ShiftRule {
  if (!s) return DEFAULT_RULE;
  return { startTime: s.start_time.slice(0, 5), endTime: s.end_time.slice(0, 5), graceMinutes: s.grace_minutes, halfDayMinutes: s.half_day_minutes, fullDayMinutes: s.full_day_minutes };
}

/** Derives worked/late/early/overtime minutes and the day status from punches. */
export function computeMetrics(tz: string, rule: ShiftRule | null, checkIn: Date, checkOut: Date | null) {
  const r = rule ?? DEFAULT_RULE;
  const inLocal = localParts(tz, checkIn).minutes;
  const start = minutesOf(r.startTime);
  let end = minutesOf(r.endTime);
  if (end <= start) end += 1440; // overnight shift
  const late = rule && inLocal - start > r.graceMinutes ? inLocal - start : 0;
  if (!checkOut) return { worked: 0, late, early: 0, overtime: 0, status: 'IN_PROGRESS' as const };
  const worked = Math.max(0, Math.round((checkOut.getTime() - checkIn.getTime()) / 60_000));
  let outLocal = localParts(tz, checkOut).minutes;
  if (outLocal < inLocal) outLocal += 1440;
  const early = rule && outLocal < end ? end - outLocal : 0;
  const overtime = Math.max(0, worked - r.fullDayMinutes);
  const status = worked >= r.fullDayMinutes ? 'PRESENT' as const : worked >= r.halfDayMinutes ? 'HALF_DAY' as const : 'ABSENT' as const;
  return { worked, late, early, overtime, status };
}

export interface DetailedDay extends AttendanceDay {
  /** Fraction of the day lost to unpaid absence (0, 0.5 or 1). Used by payroll. */
  lopFraction: number;
  /** Fraction of the day covered by approved unpaid leave (0, 0.5 or 1). */
  unpaidLeaveFraction: number;
  isWorkingDay: boolean;
}

/**
 * Builds the day-by-day attendance picture for one employee: holidays, weekly offs,
 * approved leave (paid or unpaid), punches, and absences. Days before joining or after
 * exit are omitted. Future days are UPCOMING.
 */
export async function buildDays(db: DB, companyId: string, employeeId: string, from: string, to: string): Promise<DetailedDay[]> {
  const emp = await db.selectFrom('employees').select(['branch_id', 'date_of_joining', 'exit_date']).where('id', '=', employeeId).where('company_id', '=', companyId).executeTakeFirstOrThrow();
  const cal = await loadCalendar(db, companyId, from, to, emp.branch_id);
  const today = localParts(cal.timezone).date;
  const records = new Map((await db.selectFrom('attendance_records').selectAll().where('employee_id', '=', employeeId).where('company_id', '=', companyId)
    .where('date', '>=', from).where('date', '<=', to).execute()).map((r) => [r.date, r]));
  const leaves = await db.selectFrom('leave_requests as r').innerJoin('leave_types as t', 't.id', 'r.leave_type_id')
    .select(['r.start_date', 'r.end_date', 'r.half_day', 't.is_paid', 't.name'])
    .where('r.employee_id', '=', employeeId).where('r.status', '=', 'APPROVED').where('r.start_date', '<=', to).where('r.end_date', '>=', from).execute();
  const leaveOn = (d: string) => leaves.find((l) => l.start_date <= d && l.end_date >= d);

  const days: DetailedDay[] = [];
  for (const d of eachDate(from, to)) {
    if (d < emp.date_of_joining || (emp.exit_date && d > emp.exit_date)) continue;
    const rec = records.get(d);
    const off = nonWorkingReason(cal, d);
    const leave = off ? undefined : leaveOn(d);
    const base: DetailedDay = {
      date: d, status: 'UPCOMING', checkIn: rec?.check_in ? new Date(rec.check_in).toISOString() : null,
      checkOut: rec?.check_out ? new Date(rec.check_out).toISOString() : null, workedMinutes: rec?.worked_minutes ?? 0,
      lateMinutes: rec?.late_minutes ?? 0, earlyLeaveMinutes: rec?.early_leave_minutes ?? 0, overtimeMinutes: rec?.overtime_minutes ?? 0,
      note: null, lopFraction: 0, unpaidLeaveFraction: 0, isWorkingDay: !off,
    };
    let status: DayStatus;
    if (leave && !leave.half_day) {
      status = 'LEAVE'; base.note = leave.name; base.lopFraction = leave.is_paid ? 0 : 1; base.unpaidLeaveFraction = base.lopFraction;
    } else if (leave && leave.half_day) {
      status = 'HALF_DAY_LEAVE'; base.note = leave.name;
      const workedHalf = !!rec?.check_in && (rec.status === 'PRESENT' || rec.status === 'HALF_DAY');
      base.unpaidLeaveFraction = leave.is_paid ? 0 : 0.5;
      base.lopFraction = base.unpaidLeaveFraction + (workedHalf || d > today ? 0 : 0.5);
    } else if (rec?.check_in) {
      if (rec.status === 'IN_PROGRESS' && d < today) { status = 'ABSENT'; base.note = 'Missing check-out'; }
      else status = rec.status;
      if (off) base.note = off;
      if (!off) base.lopFraction = status === 'ABSENT' ? 1 : status === 'HALF_DAY' ? 0.5 : 0;
    } else if (off) {
      status = cal.holidays.has(d) ? 'HOLIDAY' : 'WEEKLY_OFF'; base.note = off;
    } else if (d >= today) {
      status = 'UPCOMING';
    } else {
      status = 'ABSENT'; base.lopFraction = 1;
    }
    base.status = status;
    days.push(base);
  }
  return days;
}
