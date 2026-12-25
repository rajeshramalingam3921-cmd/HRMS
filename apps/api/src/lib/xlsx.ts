/**
 * A small Office Open XML (.xlsx) writer for report exports.
 *
 * Only what exports need: inline-string, number and date cells, a bold shaded header row, a frozen
 * header, column widths and an auto-filter. Text is always written as an inline string, so nothing a
 * user typed can become a formula. Characters XML 1.0 cannot carry are removed.
 */
import { strToU8, zipSync } from 'fflate';

export type XlsxCell =
  | { t: 'text'; v: string; bold?: boolean }
  | { t: 'number'; v: number; fmt?: 'money' }
  | { t: 'date'; v: string } // YYYY-MM-DD
  | null;

export interface XlsxSheet {
  name: string;
  /** Column widths in characters. */
  widths: number[];
  /** The first row is the header when `header` is set: bold, shaded, frozen and filterable. */
  rows: XlsxCell[][];
  header?: boolean;
}

// Style indexes into cellXfs below.
const S = { plain: 0, header: 1, money: 2, date: 3, bold: 4 } as const;

// eslint-disable-next-line no-control-regex
const INVALID_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const esc = (s: string) => s.replace(INVALID_XML, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 1 → A, 27 → AA. */
export function colName(n: number): string {
  let s = '';
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
  return s;
}

/** Excel serial day number (1900 date system) for an ISO date. */
export function excelDate(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86_400_000;
}

/** Excel's sheet-name rules: 1–31 characters, none of \ / * ? : [ ], not starting or ending with an apostrophe. */
export function sheetName(name: string): string {
  const n = name.replace(/[\\/*?:[\]]/g, ' ').replace(INVALID_XML, '').replace(/^'+|'+$/g, '').trim().slice(0, 31).trim();
  return n || 'Sheet';
}

function cellXml(c: XlsxCell, ref: string, header: boolean): string {
  if (c === null) return header ? `<c r="${ref}" s="${S.header}"/>` : '';
  if (c.t === 'number') {
    if (!Number.isFinite(c.v)) return '';
    return `<c r="${ref}"${c.fmt === 'money' ? ` s="${S.money}"` : ''}><v>${c.v}</v></c>`;
  }
  if (c.t === 'date') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(c.v)) return '';
    return `<c r="${ref}" s="${S.date}"><v>${excelDate(c.v)}</v></c>`;
  }
  const style = header ? S.header : c.bold ? S.bold : S.plain;
  // xml:space keeps leading/trailing spaces. Inline strings are never evaluated as formulas.
  return `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t xml:space="preserve">${esc(c.v)}</t></is></c>`;
}

function sheetXml(s: XlsxSheet): string {
  const ncol = Math.max(1, s.widths.length, ...s.rows.map((r) => r.length));
  const last = `${colName(ncol)}${Math.max(1, s.rows.length)}`;
  const pane = s.header ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' : '';
  const cols = s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.max(1, Math.min(255, w))}" customWidth="1"/>`).join('');
  const rows = s.rows.map((r, ri) => {
    const head = !!s.header && ri === 0;
    return `<row r="${ri + 1}">${r.map((c, ci) => cellXml(c, `${colName(ci + 1)}${ri + 1}`, head)).join('')}</row>`;
  }).join('');
  const filter = s.header && s.rows.length > 1 ? `<autoFilter ref="A1:${last}"/>` : '';
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + `<dimension ref="A1:${last}"/><sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews>`
    + '<sheetFormatPr defaultRowHeight="15"/>'
    + (cols ? `<cols>${cols}</cols>` : '')
    + `<sheetData>${rows}</sheetData>${filter}</worksheet>`;
}

const STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
  + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
  + '<numFmts count="1"><numFmt numFmtId="164" formatCode="dd\\-mmm\\-yyyy"/></numFmts>'
  + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>'
  + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
  + '<fill><patternFill patternType="solid"><fgColor rgb="FFD8E1ED"/><bgColor indexed="64"/></patternFill></fill></fills>'
  + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + '<cellXfs count="5">'
  + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
  + '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
  + '<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
  + '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
  + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
  + '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

export function writeXlsx(sheets: XlsxSheet[], meta: { creator: string; created: Date }): Buffer {
  const names: string[] = [];
  for (const s of sheets) {
    let n = sheetName(s.name);
    for (let i = 2; names.some((x) => x.toLowerCase() === n.toLowerCase()); i++) n = `${sheetName(s.name).slice(0, 28)} (${i})`.slice(0, 31);
    names.push(n);
  }
  const quoted = (n: string) => `'${n.replace(/'/g, "''")}'`;
  const defined = sheets.map((s, i) => (s.header && s.rows.length > 1
    ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${esc(quoted(names[i]!))}!$A$1:$${colName(Math.max(1, s.widths.length, ...s.rows.map((r) => r.length)))}$${s.rows.length}</definedName>`
    : '')).join('');
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
      + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
      + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>'),
    'docProps/core.xml': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
      + `<dc:creator>${esc(meta.creator)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${meta.created.toISOString().replace(/\.\d{3}Z$/, 'Z')}</dcterms:created></cp:coreProperties>`),
    'xl/workbook.xml': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + `<sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>`
      + (defined ? `<definedNames>${defined}</definedNames>` : '') + '</workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
      + `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    'xl/styles.xml': strToU8(STYLES),
  };
  sheets.forEach((s, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s)); });
  return Buffer.from(zipSync(files, { level: 6 }));
}
