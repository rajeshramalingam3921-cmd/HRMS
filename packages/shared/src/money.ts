/**
 * Money is carried as integer paise (1 rupee = 100 paise) everywhere: database, API and UI.
 * Conversions to and from decimal strings are done with string arithmetic, never floats.
 */

const MONEY_RE = /^(\d{1,11})(?:\.(\d{1,2}))?$/;

/** "1234.5" → 123450. Returns null if the text is not a non-negative amount with at most 2 decimals. */
export function parsePaise(text: string): number | null {
  const m = MONEY_RE.exec(text.trim().replace(/,/g, ''));
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

/** 123450 → "1234.50" */
export function paiseToDecimal(paise: number): string {
  const neg = paise < 0;
  const a = Math.abs(paise);
  return `${neg ? '-' : ''}${Math.trunc(a / 100)}.${String(a % 100).padStart(2, '0')}`;
}

const inrWhole = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

/** 123450 → "₹1,234.50". Grouping uses Indian digit grouping. */
export function formatPaise(paise: number, opts: { whole?: boolean } = {}): string {
  const neg = paise < 0;
  const a = Math.abs(paise);
  const rupees = Math.trunc(a / 100);
  const body = opts.whole ? inrWhole.format(Math.round(a / 100)) : `${inrWhole.format(rupees)}.${String(a % 100).padStart(2, '0')}`;
  return `${neg ? '−' : ''}₹${body}`;
}

/** "12" | "0.75" (percent with up to 2 decimals) → basis points (1200 | 75). */
export function parsePercentBp(text: string): number | null {
  const m = /^(\d{1,2})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

export const bpToPercent = (bp: number) => `${Math.trunc(bp / 100)}${bp % 100 ? `.${String(bp % 100).padStart(2, '0').replace(/0$/, '')}` : ''}`;
