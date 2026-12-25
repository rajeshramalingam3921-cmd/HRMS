import { createRequire } from 'node:module';

/**
 * Unicode fonts for PDF exports: Noto Sans (SIL Open Font License, bundled via @fontsource)
 * for Latin, Latin Extended (incl. ₹) and the main Indian scripts. Fontsource ships one file per
 * script, so text is split into runs and each run uses the font that has its glyphs. Characters
 * no bundled font covers (e.g. CJK, emoji) are printed as "?".
 */
const require = createRequire(import.meta.url);
const file = (pkg: string, name: string) => require.resolve(`@fontsource/${pkg}/files/${name}.woff`);

interface Face { name: string; path: string; test: (cp: number) => boolean }
const range = (a: number, b: number) => (cp: number) => cp >= a && cp <= b;
const indic = (pkg: string, sub: string, a: number, b: number): Face => ({ name: sub, path: file(pkg, `${pkg}-${sub}-400-normal`), test: range(a, b) });

const FACES: Face[] = [
  { name: 'latin', path: file('noto-sans', 'noto-sans-latin-400-normal'), test: (cp) => cp <= 0xff || (cp >= 0x2000 && cp <= 0x206f) || cp === 0x20ac || cp === 0x2122 || cp === 0x2212 },
  { name: 'latin-ext', path: file('noto-sans', 'noto-sans-latin-ext-400-normal'), test: (cp) => (cp >= 0x100 && cp <= 0x24f) || (cp >= 0x1e00 && cp <= 0x1eff) || (cp >= 0x20a0 && cp <= 0x20c0) },
  indic('noto-sans-devanagari', 'devanagari', 0x0900, 0x097f),
  indic('noto-sans-bengali', 'bengali', 0x0980, 0x09ff),
  indic('noto-sans-gurmukhi', 'gurmukhi', 0x0a00, 0x0a7f),
  indic('noto-sans-gujarati', 'gujarati', 0x0a80, 0x0aff),
  indic('noto-sans-oriya', 'oriya', 0x0b00, 0x0b7f),
  indic('noto-sans-tamil', 'tamil', 0x0b80, 0x0bff),
  indic('noto-sans-telugu', 'telugu', 0x0c00, 0x0c7f),
  indic('noto-sans-kannada', 'kannada', 0x0c80, 0x0cff),
  indic('noto-sans-malayalam', 'malayalam', 0x0d00, 0x0d7f),
];
const BOLD = { name: 'latin-bold', path: file('noto-sans', 'noto-sans-latin-700-normal') };
/** Joiners and dandas belong to the run they sit in (shared across Indic scripts). */
const isJoiner = (cp: number) => cp === 0x200c || cp === 0x200d || cp === 0x0964 || cp === 0x0965;

export function registerFonts(doc: PDFKit.PDFDocument) {
  for (const f of [...FACES, BOLD]) doc.registerFont(f.name, f.path);
}

export interface Run { font: string; text: string }

/** Split text into runs by font. In bold, Latin uses the bold face; other scripts stay regular. */
export function toRuns(text: string, bold = false): Run[] {
  const runs: Run[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    let font: string;
    let out = ch;
    if (isJoiner(cp) && runs.length) font = runs[runs.length - 1]!.font;
    else {
      const face = FACES.find((f) => f.test(cp));
      font = face ? face.name : 'latin';
      if (!face) out = '?';
    }
    if (bold && font === 'latin') font = BOLD.name;
    const last = runs[runs.length - 1];
    if (last && last.font === font) last.text += out;
    else runs.push({ font, text: out });
  }
  return runs;
}

const width = (doc: PDFKit.PDFDocument, runs: Run[], size: number) => runs.reduce((a, r) => a + doc.font(r.font).fontSize(size).widthOfString(r.text), 0);

/** Draw text on one line within [x, x+w], truncating with an ellipsis, left or right aligned. */
export function drawFitted(doc: PDFKit.PDFDocument, text: string, x: number, y: number, w: number, opts: { size: number; bold?: boolean; align?: 'left' | 'right'; color: string }) {
  let runs = toRuns(text, opts.bold);
  if (width(doc, runs, opts.size) > w) {
    const chars = [...text];
    while (chars.length > 1) {
      chars.pop();
      runs = toRuns(chars.join('').trimEnd() + '…', opts.bold);
      if (width(doc, runs, opts.size) <= w) break;
    }
  }
  let cx = opts.align === 'right' ? x + w - width(doc, runs, opts.size) : x;
  doc.fillColor(opts.color);
  for (const r of runs) {
    doc.font(r.font).fontSize(opts.size).text(r.text, cx, y, { lineBreak: false });
    cx += doc.widthOfString(r.text);
  }
}

