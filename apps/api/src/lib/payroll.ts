/**
 * Payroll calculation engine — pure functions, integer paise only.
 *
 * Statutory parameters (PF, ESI, PT) are never hard-coded here: they come from the company's
 * statutory rule table, each with a jurisdiction, effective period, source reference and
 * verification status. Income-tax (TDS) is not computed; it is entered per employee per run as
 * a deduction adjustment, because the correct figure depends on regime choice, declarations and
 * projections that must be confirmed by a qualified person.
 */

export type RoundTo = 'RUPEE' | 'PAISE';

/** a × num ÷ den, rounded half-up to an integer (inputs are non-negative integers). */
export function mulDiv(a: number, num: number, den: number): number {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(num) || !Number.isSafeInteger(den) || den <= 0) {
    throw new RangeError('mulDiv expects safe integers and a positive denominator');
  }
  const n = BigInt(a) * BigInt(num);
  const d = BigInt(den);
  const q = n / d;
  const r = n % d;
  const out = r * 2n >= d ? q + 1n : q;
  if (out > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Amount too large');
  return Number(out);
}

export function roundPaise(paise: number, to: RoundTo): number {
  return to === 'RUPEE' ? mulDiv(paise, 1, 100) * 100 : paise;
}

/** paise × basisPoints ÷ 10000, half-up, then rounded per rule. */
export const applyBp = (paise: number, bp: number, to: RoundTo) => roundPaise(mulDiv(paise, bp, 10_000), to);

export interface PfRule { id: string; verified: boolean; employeeRate: number; employerRate: number; wageCeiling: number | null; roundTo: RoundTo }
export interface EsiRule { id: string; verified: boolean; employeeRate: number; employerRate: number; grossCeiling: number; roundTo: RoundTo }
export interface PtRule { id: string; verified: boolean; jurisdiction: string; slabs: { upTo: number | null; amount: number }[]; roundTo: RoundTo }

export interface CalcComponent { code: string; name: string; kind: 'EARNING' | 'DEDUCTION'; monthly: number; isPfWage: boolean; prorate: boolean }
export interface CalcAdjustment { code: string; label: string; kind: 'EARNING' | 'DEDUCTION'; amount: number; note?: string | null }

export interface CalcInput {
  daysInPeriod: number;
  employedDays: number; // may be fractional only in .5 steps (never in practice: whole days)
  lopDays: number; // multiples of 0.5
  components: CalcComponent[];
  adjustments: CalcAdjustment[];
  pf: PfRule | null;
  esi: EsiRule | null;
  pt: PtRule | null;
}

export interface CalcLine { kind: 'EARNING' | 'DEDUCTION' | 'EMPLOYER'; code: string; label: string; amount: number; basis: Record<string, unknown> }

export interface CalcResult {
  payableDays: number;
  lines: CalcLine[];
  gross: number;
  deductions: number;
  net: number;
  employer: number;
  warnings: string[];
  rulesUsed: { id: string; verified: boolean }[];
}

const toHalves = (n: number) => {
  const h = Math.round(n * 2);
  if (Math.abs(h - n * 2) > 1e-9) throw new RangeError('Day counts must be multiples of 0.5');
  return h;
};

export function calculateEmployee(input: CalcInput): CalcResult {
  const warnings: string[] = [];
  const lines: CalcLine[] = [];
  const rulesUsed: CalcResult['rulesUsed'] = [];
  const employedH = toHalves(input.employedDays);
  const lopH = Math.min(toHalves(input.lopDays), employedH);
  const payableH = employedH - lopH;
  const periodH = input.daysInPeriod * 2;

  const sorted = [...input.components];
  let pfWage = 0;
  let fullMonthlyGross = 0;
  for (const c of sorted.filter((x) => x.kind === 'EARNING')) {
    fullMonthlyGross += c.monthly;
    const amount = c.prorate ? mulDiv(c.monthly, payableH, periodH) : payableH > 0 ? c.monthly : 0;
    if (c.isPfWage) pfWage += amount;
    lines.push({ kind: 'EARNING', code: c.code, label: c.name, amount,
      basis: c.prorate ? { monthly: c.monthly, payableDays: payableH / 2, daysInPeriod: input.daysInPeriod, method: 'monthly × payable days ÷ days in period' } : { monthly: c.monthly, method: 'fixed (not prorated)' } });
  }
  for (const a of input.adjustments.filter((x) => x.kind === 'EARNING')) {
    lines.push({ kind: 'EARNING', code: a.code, label: a.label, amount: a.amount, basis: { method: 'one-time adjustment', note: a.note ?? null } });
  }
  const gross = lines.filter((l) => l.kind === 'EARNING').reduce((s, l) => s + l.amount, 0);

  if (input.pf) {
    const base = input.pf.wageCeiling !== null ? Math.min(pfWage, input.pf.wageCeiling) : pfWage;
    const ee = applyBp(base, input.pf.employeeRate, input.pf.roundTo);
    const er = applyBp(base, input.pf.employerRate, input.pf.roundTo);
    const basis = { ruleId: input.pf.id, pfWages: pfWage, wageCeiling: input.pf.wageCeiling, base, roundTo: input.pf.roundTo, verified: input.pf.verified };
    lines.push({ kind: 'DEDUCTION', code: 'PF_EE', label: 'Provident Fund (employee)', amount: ee, basis: { ...basis, rateBp: input.pf.employeeRate } });
    lines.push({ kind: 'EMPLOYER', code: 'PF_ER', label: 'Provident Fund (employer)', amount: er, basis: { ...basis, rateBp: input.pf.employerRate } });
    rulesUsed.push({ id: input.pf.id, verified: input.pf.verified });
  }
  if (input.esi) {
    if (fullMonthlyGross <= input.esi.grossCeiling) {
      const basis = { ruleId: input.esi.id, gross, eligibilityGross: fullMonthlyGross, grossCeiling: input.esi.grossCeiling, roundTo: input.esi.roundTo, verified: input.esi.verified };
      lines.push({ kind: 'DEDUCTION', code: 'ESI_EE', label: 'ESI (employee)', amount: applyBp(gross, input.esi.employeeRate, input.esi.roundTo), basis: { ...basis, rateBp: input.esi.employeeRate } });
      lines.push({ kind: 'EMPLOYER', code: 'ESI_ER', label: 'ESI (employer)', amount: applyBp(gross, input.esi.employerRate, input.esi.roundTo), basis: { ...basis, rateBp: input.esi.employerRate } });
    }
    rulesUsed.push({ id: input.esi.id, verified: input.esi.verified });
  }
  if (input.pt) {
    const slabs = [...input.pt.slabs].sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity));
    const slab = slabs.find((s) => s.upTo === null || gross <= s.upTo);
    const amount = roundPaise(slab?.amount ?? 0, input.pt.roundTo);
    if (amount > 0) {
      lines.push({ kind: 'DEDUCTION', code: 'PT', label: `Professional Tax (${input.pt.jurisdiction})`, amount,
        basis: { ruleId: input.pt.id, gross, slabUpTo: slab?.upTo ?? null, verified: input.pt.verified } });
    }
    rulesUsed.push({ id: input.pt.id, verified: input.pt.verified });
  }
  for (const c of sorted.filter((x) => x.kind === 'DEDUCTION')) {
    const amount = c.prorate ? mulDiv(c.monthly, payableH, periodH) : payableH > 0 ? c.monthly : 0;
    if (amount > 0) lines.push({ kind: 'DEDUCTION', code: c.code, label: c.name, amount, basis: { monthly: c.monthly, method: c.prorate ? 'prorated' : 'fixed' } });
  }
  for (const a of input.adjustments.filter((x) => x.kind === 'DEDUCTION')) {
    lines.push({ kind: 'DEDUCTION', code: a.code, label: a.label, amount: a.amount, basis: { method: 'one-time adjustment', note: a.note ?? null } });
  }

  const deductions = lines.filter((l) => l.kind === 'DEDUCTION').reduce((s, l) => s + l.amount, 0);
  const employer = lines.filter((l) => l.kind === 'EMPLOYER').reduce((s, l) => s + l.amount, 0);
  const net = gross - deductions;
  if (net < 0) warnings.push('Deductions exceed earnings; net pay is negative.');
  if (lopH > 0) warnings.push(`${lopH / 2} loss-of-pay day(s) applied.`);
  return { payableDays: payableH / 2, lines, gross, deductions, net, employer, warnings, rulesUsed };
}

/** Escapes a CSV field and neutralises spreadsheet formula injection. */
export function csvField(v: unknown): string {
  if (typeof v === 'number') return String(v);
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const csvRow = (cells: unknown[]) => cells.map(csvField).join(',');
