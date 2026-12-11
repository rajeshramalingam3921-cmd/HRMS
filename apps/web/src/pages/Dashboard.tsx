import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight, BadgeCheck, BriefcaseBusiness, CalendarCheck, CalendarDays, Clock, GraduationCap, Inbox, LifeBuoy, RefreshCw, Table2, UserMinus, UserPlus, Users, type LucideIcon,
} from 'lucide-react';
import { EMPLOYMENT_TYPE_LABELS, type DashboardSummary } from '@peopleos/shared';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, formatDateTime, formatNumber, monthLabel } from '../lib/format';
import { Button } from '../components/ui/Button';
import { Card, CardHeader } from '../components/ui/Card';
import { Alert, EmptyState, Skeleton } from '../components/ui/Feedback';
import { AnnouncementList } from './Policies';

const SCOPE_TEXT: Record<string, string> = {
  company: 'Company-wide figures',
  department: 'Figures for your department',
  team: 'Figures for your team',
  self: 'Your record',
};

const STAT_TONES = {
  blue: 'bg-primary-soft text-primary',
  green: 'bg-success-soft text-success',
  amber: 'bg-warning-soft text-warning',
  violet: 'bg-violet-soft text-violet',
} as const;

function Stat({ label, value, sub, icon: Icon, to, tone = 'blue' }: {
  label: string; value: number; sub?: string; icon: LucideIcon; to?: string; tone?: keyof typeof STAT_TONES;
}) {
  const body = (
    <div className="flex items-start justify-between gap-3 p-5">
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-muted">{label}</p>
        <p className="mt-2 text-[30px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-ink">{formatNumber(value)}</p>
        {sub && <p className="mt-2.5 text-xs text-muted">{sub}</p>}
      </div>
      <div className={`flex size-10 shrink-0 items-center justify-center rounded-xl ${STAT_TONES[tone]}`}><Icon className="size-5" aria-hidden /></div>
    </div>
  );
  return (
    <Card className={to ? 'transition-[border-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:border-line-strong hover:shadow-[var(--shadow-card-hover)] motion-reduce:hover:translate-y-0' : undefined}>
      {to ? <Link to={to} className="block rounded-[var(--radius-card)]">{body}</Link> : body}
    </Card>
  );
}

function HBar({ rows, label }: { rows: { name: string; count: number; to?: string }[]; label: string }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  if (!rows.length) return <EmptyState icon={Users} title="No employees yet" description="Headcount appears once employee records are added." />;
  return (
    <ul className="space-y-3 p-5" aria-label={label}>
      {rows.map((r) => (
        <li key={r.name} className="grid grid-cols-[minmax(90px,150px)_1fr_auto] items-center gap-3 text-sm">
          {r.to ? <Link to={r.to} className="truncate text-ink hover:underline">{r.name}</Link> : <span className="truncate text-ink">{r.name}</span>}
          <div className="h-2 overflow-hidden rounded-full bg-accent-soft" aria-hidden>
            <div className="h-full rounded-full bg-series-1" style={{ width: `${(r.count / max) * 100}%`, minWidth: r.count ? 4 : 0 }} />
          </div>
          <span className="w-8 text-right tabular-nums text-muted">{formatNumber(r.count)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Joiners vs exits per month — paired bars, one shared axis, hover tooltip and a table view. */
function MovementChart({ data }: { data: DashboardSummary['movement'] }) {
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const max = Math.max(1, ...data.flatMap((d) => [d.joiners, d.exits]));
  const niceMax = Math.max(2, Math.ceil(max / 2) * 2);
  const W = 640, H = 200, padL = 28, padB = 22, padT = 8;
  const plotW = W - padL, plotH = H - padB - padT;
  const slot = plotW / data.length;
  const barW = Math.min(14, slot / 3);
  const y = (v: number) => padT + plotH - (v / niceMax) * plotH;
  const ticks = [0, niceMax / 2, niceMax];

  return (
    <Card>
      <CardHeader
        title="Joiners and exits by month"
        description="Last 12 months, from joining and exit dates"
        actions={<Button size="sm" variant="ghost" icon={<Table2 className="size-4" />} onClick={() => setAsTable((t) => !t)} aria-pressed={asTable}>{asTable ? 'Chart' : 'Table'}</Button>}
      />
      <div className="flex items-center gap-4 px-4 pt-3 text-xs text-muted">
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-series-1" aria-hidden />Joiners</span>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-series-2" aria-hidden />Exits</span>
      </div>
      {asTable ? (
        <div className="overflow-x-auto p-4">
          <table className="w-full text-sm">
            <caption className="sr-only">Joiners and exits by month</caption>
            <thead><tr className="text-left text-xs text-muted"><th className="py-1.5 font-medium">Month</th><th className="py-1.5 text-right font-medium">Joiners</th><th className="py-1.5 text-right font-medium">Exits</th></tr></thead>
            <tbody>{data.map((d) => (
              <tr key={d.month} className="border-t border-line"><td className="py-1.5">{d.month}</td><td className="py-1.5 text-right tabular-nums">{d.joiners}</td><td className="py-1.5 text-right tabular-nums">{d.exits}</td></tr>
            ))}</tbody>
          </table>
        </div>
      ) : (
        <div className="relative px-2 pb-3 pt-2">
          <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Bar chart of monthly joiners and exits. Use the Table button for values.">
            {ticks.map((t) => (
              <g key={t}>
                <line x1={padL} x2={W} y1={y(t)} y2={y(t)} stroke="var(--pos-border)" strokeWidth={1} />
                <text x={padL - 6} y={y(t) + 3.5} textAnchor="end" fontSize={10} fill="var(--pos-text-muted)">{t}</text>
              </g>
            ))}
            {data.map((d, i) => {
              const cx = padL + slot * i + slot / 2;
              const bar = (v: number, x: number, color: string) => v > 0 && (
                <path d={`M${x},${y(0)} V${y(v) + 4} q0,-4 4,-4 h${barW - 8} q4,0 4,4 V${y(0)} Z`} fill={color} />
              );
              return (
                <g key={d.month} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}>
                  <rect x={cx - slot / 2} y={padT} width={slot} height={plotH} fill={hover === i ? 'var(--pos-accent-soft)' : 'transparent'} />
                  {bar(d.joiners, cx - barW - 1, 'var(--series-1)')}
                  {bar(d.exits, cx + 1, 'var(--series-2)')}
                  <text x={cx} y={H - 6} textAnchor="middle" fontSize={10} fill="var(--pos-text-muted)">{monthLabel(d.month)}</text>
                </g>
              );
            })}
          </svg>
          {hover !== null && data[hover] && (
            <div className="pointer-events-none absolute top-2 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs shadow-[var(--shadow-pop)]"
              style={{ left: `clamp(8px, ${((padL + slot * hover + slot / 2) / W) * 100}% - 50px, calc(100% - 120px))` }}>
              <p className="font-medium text-ink">{data[hover].month}</p>
              <p className="text-muted">Joiners: <span className="tabular-nums text-ink">{data[hover].joiners}</span></p>
              <p className="text-muted">Exits: <span className="tabular-nums text-ink">{data[hover].exits}</span></p>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

export function DashboardPage() {
  const { me } = useAuth();
  const { data, isPending, error, refetch, isFetching } = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => api<DashboardSummary>('/api/dashboard/summary'),
  });

  return (
    <>
      <section className="hero-surface relative mb-6 overflow-hidden rounded-[var(--radius-card)] px-6 py-6 text-white shadow-[var(--shadow-card)] sm:px-8">
        <div className="relative flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            {me?.activeCompany && <p className="text-[12px] font-semibold uppercase tracking-[0.14em] text-[#9db5ff]">{me.activeCompany.companyName}</p>}
            <h1 className="mt-1.5 first:mt-0 text-[26px] font-semibold leading-tight tracking-[-0.015em]">Welcome back, {me?.user.fullName.split(' ')[0] ?? ''}</h1>
            <p className="mt-1 text-sm text-[#c4d0e6]">{data ? `${SCOPE_TEXT[data.scope]} · updated ${formatDateTime(data.asOf)}` : 'Loading your workforce overview…'}</p>
          </div>
          <Button size="sm" icon={<RefreshCw className="size-4" />} onClick={() => refetch()} loading={isFetching && !isPending}
            className="border-white/20! bg-white/10! text-white! shadow-none! hover:bg-white/20!">Refresh</Button>
        </div>
      </section>
      {error && <Alert title="Could not load the dashboard">{(error as Error).message}</Alert>}
      {isPending ? (
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => <Card key={i} className="p-4"><Skeleton className="h-3 w-24" /><Skeleton className="mt-3 h-7 w-16" /></Card>)}
          <Card className="h-64 p-4 sm:col-span-2"><Skeleton className="h-full" /></Card>
          <Card className="h-64 p-4 sm:col-span-2"><Skeleton className="h-full" /></Card>
        </div>
      ) : data && (
        <div className="space-y-5">
          <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="Current headcount" value={data.headcount.total} icon={Users} to="/employees"
              sub={`${formatNumber(data.headcount.active)} active · ${formatNumber(data.headcount.probation)} on probation`} />
            <Stat label="New hires (30 days)" value={data.newHiresLast30Days} icon={UserPlus} tone="green" to="/employees?sort=dateOfJoining&order=desc" />
            <Stat label="Upcoming exits (30 days)" value={data.upcomingExits30Days} icon={UserMinus} tone="amber" to="/employees?status=NOTICE_PERIOD"
              sub={`${formatNumber(data.headcount.noticePeriod)} serving notice`} />
            <Stat label="Probation ending (30 days)" value={data.probationEnding30Days} icon={CalendarCheck} tone="violet" to="/employees?status=PROBATION"
              sub={`${formatNumber(data.headcount.inactive)} inactive · ${formatNumber(data.headcount.exited)} exited`} />
          </div>

          <AnnouncementList compact />

          {(data.today || data.pendingApprovals.leave + data.pendingApprovals.attendance > 0) && (
            <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
              {data.today ? (
                <Card>
                  <CardHeader title={`Attendance today · ${formatDate(data.today.date)}`}
                    description={data.today.isWorkingDay ? 'Live check-ins for people in your scope' : `Not a working day (${data.today.nonWorkingReason})`}
                    actions={<Link to="/attendance?tab=team" className="text-[13px] text-muted hover:text-ink hover:underline">Team view</Link>} />
                  <dl className="grid grid-cols-2 gap-px bg-line sm:grid-cols-4">
                    {([['Checked in', data.today.present], ['Late', data.today.late], ['On leave', data.today.onLeave], ['Not checked in', data.today.notCheckedIn]] as const).map(([l, n]) => (
                      <div key={l} className="bg-surface px-5 py-4">
                        <dt className="text-[13px] text-muted">{l}</dt>
                        <dd className="mt-1 text-[22px] font-semibold tracking-tight tabular-nums">{formatNumber(n)}</dd>
                      </div>
                    ))}
                  </dl>
                </Card>
              ) : <div />}
              <Card>
                <CardHeader title="Waiting for your approval" />
                <ul className="divide-y divide-line">
                  {([['Leave requests', data.pendingApprovals.leave, '/leave?tab=approvals', CalendarDays], ['Attendance corrections', data.pendingApprovals.attendance, '/attendance?tab=approvals', Clock]] as const).map(([l, n, to, Icon]) => (
                    <li key={l}>
                      <Link to={to} className="flex items-center gap-3 px-5 py-3 text-sm transition-colors hover:bg-surface-2">
                        <Icon className="size-4 text-muted" aria-hidden />
                        <span className="flex-1">{l}</span>
                        <span className={`tabular-nums ${n ? 'font-semibold text-ink' : 'text-muted'}`}>{formatNumber(n)}</span>
                        <ArrowRight className="size-3.5 text-muted" aria-hidden />
                      </Link>
                    </li>
                  ))}
                </ul>
                {data.pendingApprovals.leave + data.pendingApprovals.attendance === 0 && <p className="flex items-center gap-2 px-4 pb-3 text-xs text-muted"><Inbox className="size-3.5" aria-hidden />All caught up</p>}
              </Card>
            </div>
          )}

          <div className="grid gap-5 xl:grid-cols-[1.4fr_1fr]">
            <MovementChart data={data.movement} />
            <Card>
              <CardHeader title="Headcount by department" description="Current employees, excluding exits" />
              <HBar label="Headcount by department" rows={data.byDepartment.map((d) => ({ name: d.name, count: d.count, to: d.id ? `/employees?departmentId=${d.id}` : undefined }))} />
            </Card>
          </div>

          <div className="grid gap-5 lg:grid-cols-3">
            <Card>
              <CardHeader title="By location" />
              <HBar label="Headcount by location" rows={data.byBranch.map((b) => ({ name: b.name, count: b.count, to: b.id ? `/employees?branchId=${b.id}` : undefined }))} />
            </Card>
            <Card>
              <CardHeader title="By employment type" />
              <HBar label="Headcount by employment type" rows={data.byEmploymentType.map((t) => ({ name: EMPLOYMENT_TYPE_LABELS[t.type], count: t.count, to: `/employees?employmentType=${t.type}` }))} />
            </Card>
            <Card>
              <CardHeader title="Talent & service" description="Live counts for the modules you can see" />
              {!data.recruitment && !data.helpdesk && !data.learning ? <p className="px-4 pb-4 text-sm text-muted">Your role does not include recruitment, helpdesk or learning figures.</p> : (
                <ul className="divide-y divide-line">
                  {([
                    ...(data.recruitment ? [
                      ['Open requisitions', data.recruitment.openRequisitions, `${formatNumber(data.recruitment.openPositions)} positions`, '/recruitment', BriefcaseBusiness],
                      ['Candidates in pipeline', data.recruitment.activeCandidates, null, '/recruitment', Users],
                      ...(data.recruitment.awaitingApproval ? [['Requisitions awaiting your approval', data.recruitment.awaitingApproval, null, '/recruitment', Inbox]] : []),
                    ] : []),
                    ...(data.helpdesk ? [
                      ['Open helpdesk tickets', data.helpdesk.open, `${formatNumber(data.helpdesk.unassigned)} unassigned`, '/helpdesk?tab=queue', LifeBuoy],
                      ['Tickets past target', data.helpdesk.overdue, null, '/helpdesk?tab=queue', Clock],
                    ] : []),
                    ...(data.learning ? [
                      ['Overdue course assignments', data.learning.overdueCourses, null, '/learning?tab=team', GraduationCap],
                      ['Certifications expiring in 60 days', data.learning.expiringCertifications, null, '/learning?tab=team', BadgeCheck],
                      ...(data.learning.pendingVerifications ? [['Certifications to verify', data.learning.pendingVerifications, null, '/learning?tab=verify', Inbox]] : []),
                    ] : []),
                  ] as [string, number, string | null, string, LucideIcon][]).map(([l, n, sub, to, Icon]) => (
                    <li key={l}>
                      <Link to={to} className="flex items-center gap-3 px-5 py-2.5 text-sm transition-colors hover:bg-surface-2">
                        <Icon className="size-4 text-muted" aria-hidden />
                        <span className="flex-1">{l}{sub && <span className="block text-xs text-muted">{sub}</span>}</span>
                        <span className={`tabular-nums ${n ? 'font-semibold text-ink' : 'text-muted'}`}>{formatNumber(n)}</span>
                        <ArrowRight className="size-3.5 text-muted" aria-hidden />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </div>
      )}
    </>
  );
}
