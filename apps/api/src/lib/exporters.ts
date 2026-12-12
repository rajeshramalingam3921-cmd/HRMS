import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import type { ReportColumnInfo } from '@peopleos/shared';
import { csvRow } from './payroll.js';
import { drawFitted, registerFonts } from './pdfFonts.js';

/** A finished table to write out. Values come from runReport: money as decimal rupee strings, dates as YYYY-MM-DD. */
export interface ExportTable {
  title: string;
  /** Plain-language lines describing filters, shown in the file. */
  notes: string[];
  generatedAt: Date;
  timezone: string;
  columns: ReportColumnInfo[];
  rows: (string | number | boolean | null)[][];
}

const headLabel = (c: ReportColumnInfo) => (c.type === 'money' ? `${c.label} (INR)` : c.label);
const cellText = (c: ReportColumnInfo, v: string | number | boolean | null) =>
  v === null ? '' : c.type === 'boolean' ? (v ? 'Yes' : 'No') : String(v);
const stamp = (t: ExportTable) => new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: t.timezone }).format(t.generatedAt);

/** CSV with a BOM for Excel; cells starting with = + - @ are neutralised (csvRow). */
export function toCsv(t: ExportTable): Buffer {
  const lines = [csvRow(t.columns.map(headLabel)), ...t.rows.map((r) => csvRow(t.columns.map((c, i) => cellText(c, r[i]!))))];
  return Buffer.from('﻿' + lines.join('\r\n') + '\r\n', 'utf8');
}

/** XLSX: typed cells (numbers, dates), frozen header, and an About sheet with the filters. Text is always written as text, never as a formula. */
export async function toXlsx(t: ExportTable): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'NUVYENTRA PeopleOS';
  wb.created = t.generatedAt;
  const ws = wb.addWorksheet(t.title.slice(0, 31).replace(/[\\/*?:[\]]/g, ' '), { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = t.columns.map((c) => ({
    header: headLabel(c), key: c.key,
    width: Math.min(40, Math.max(10, headLabel(c).length + 2, ...t.rows.slice(0, 200).map((r) => cellText(c, r[t.columns.indexOf(c)]!).length + 2))),
    style: c.type === 'money' ? { numFmt: '#,##0.00' } : c.type === 'date' ? { numFmt: 'dd-mmm-yyyy' } : {},
  }));
  ws.getRow(1).font = { bold: true };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD8E1ED' } };
  for (const r of t.rows) {
    ws.addRow(t.columns.map((c, i) => {
      const v = r[i];
      if (v === null || v === undefined) return null;
      if (c.type === 'money' || c.type === 'number') return Number(v);
      if (c.type === 'date') return new Date(`${v}T00:00:00Z`);
      if (c.type === 'boolean') return v ? 'Yes' : 'No';
      return { richText: [{ text: String(v) }] };
    }));
  }
  if (t.rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: t.columns.length } };
  const about = wb.addWorksheet('About');
  about.columns = [{ width: 18 }, { width: 80 }];
  for (const [k, v] of [['Report', t.title], ['Generated', stamp(t)], ['Rows', String(t.rows.length)], ...t.notes.map((n, i) => [i ? '' : 'Filters', n]),
    ['Note', 'Contains only data the person who ran it is allowed to see. Handle as confidential.']] as [string, string][]) {
    about.addRow([k, { richText: [{ text: v }] }]).getCell(1).font = { bold: true };
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** "1234567.50" → "12,34,567.50" (Indian digit grouping) without going through floating point. */
const groupINR = (v: string) => {
  const [int = '0', frac] = v.replace('-', '').split('.');
  const head = int.length > 3 ? int.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + int.slice(-3) : int;
  return `${v.startsWith('-') ? '-' : ''}${head}${frac !== undefined ? '.' + frac : ''}`;
};
export const MAX_PDF_COLUMNS = 14;
export const MAX_PDF_ROWS = 2_000;

export function toPdf(t: ExportTable): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36, bufferPages: true, info: { Title: t.title, Creator: 'NUVYENTRA PeopleOS' } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    registerFonts(doc);

    const left = 36, width = doc.page.width - 72, bottom = doc.page.height - 48, rowH = 15;
    const weight = (c: ReportColumnInfo) => (c.type === 'text' ? 1.5 : c.type === 'boolean' ? 0.6 : c.type === 'number' ? 0.7 : 0.95);
    const total = t.columns.reduce((a, c) => a + weight(c), 0);
    const widths = t.columns.map((c) => (weight(c) / total) * width);
    const drawRow = (cells: string[], y: number, header: boolean) => {
      let x = left;
      cells.forEach((cell, i) => {
        const c = t.columns[i]!;
        drawFitted(doc, cell, x + 3, y + 3.5, widths[i]! - 6, { size: 7.5, bold: header, color: '#172033', align: c.type === 'money' || c.type === 'number' ? 'right' : 'left' });
        x += widths[i]!;
      });
    };
    const header = (y: number) => {
      doc.rect(left, y, width, rowH).fill('#D8E1ED');
      drawRow(t.columns.map(headLabel), y, true);
      return y + rowH;
    };

    drawFitted(doc, t.title, left, 36, width, { size: 14, bold: true, color: '#111F38' });
    drawFitted(doc, `Generated ${stamp(t)} · ${t.rows.length} row${t.rows.length === 1 ? '' : 's'}${t.notes.length ? ' · ' + t.notes.join(' · ') : ''}`, left, 58, width, { size: 8, color: '#5b6578' });
    let y = header(76);
    t.rows.forEach((r, idx) => {
      if (y + rowH > bottom) { doc.addPage(); y = header(36); }
      if (idx % 2 === 1) doc.rect(left, y, width, rowH).fill('#F2F5F9');
      drawRow(t.columns.map((c, i) => (c.type === 'money' && r[i] !== null ? groupINR(String(r[i])) : cellText(c, r[i]!))), y, false);
      y += rowH;
    });
    if (!t.rows.length) doc.font('latin').fontSize(9).fillColor('#5b6578').text('No rows match these filters.', left, y + 6);

    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0; // the footer sits in the margin; without this pdfkit would start a new page
      doc.font('latin').fontSize(7).fillColor('#5b6578')
        .text(`Confidential · NUVYENTRA PeopleOS · Page ${i + 1} of ${range.count}`, left, doc.page.height - 30, { width, align: 'center', lineBreak: false });
    }
    doc.end();
  });
}
