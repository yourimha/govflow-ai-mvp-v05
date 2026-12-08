import { calculateExecutionRate, classifyExecutionRate, validateThresholds } from './analytics.mjs';

const EXPORT_COLUMNS = [
  ['시스템', 'sourceLabel'], ['사업번호', 'projectId'], ['사업명', 'projectName'], ['관리기관', 'managingAgency'],
  ['총예산', 'totalBudget'], ['교부 결정액', 'grantAmount'], ['집행액', 'executedAmount'], ['잔액', 'remainingAmount'],
  ['집행률(%)', 'executionRate'], ['집행판정', 'executionStatus'], ['기준일', 'asOfDate']
];

const xmlEscape = (value) => String(value ?? '').replace(/[<>&'\"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '\"': '&quot;' }[c]));
const displayValue = (value) => value == null ? '' : value;

export function buildDashboardRows(records, thresholds) {
  const validThresholds = validateThresholds(thresholds);
  return records.map((record) => {
    const rate = calculateExecutionRate(record);
    const classification = classifyExecutionRate(rate, validThresholds);
    return {
      sourceLabel: record.sourceLabel ?? record.source ?? '', projectId: record.projectId ?? '', projectName: record.projectName ?? '',
      managingAgency: record.managingAgency ?? '', totalBudget: record.totalBudget ?? null, grantAmount: record.grantAmount ?? null,
      executedAmount: record.executedAmount ?? null, remainingAmount: record.remainingAmount ?? null,
      executionRate: rate == null ? null : Number(rate.toFixed(2)), executionStatus: classification.label, asOfDate: record.asOfDate ?? ''
    };
  });
}

export function toCsv(rows) {
  const cell = (value) => `"${String(displayValue(value)).replace(/"/g, '""')}"`;
  return '\uFEFF' + [EXPORT_COLUMNS.map(([label]) => cell(label)).join(','), ...rows.map((row) => EXPORT_COLUMNS.map(([, key]) => cell(row[key])).join(','))].join('\r\n');
}

const crcTable = (() => { const table = []; for (let n = 0; n < 256; n += 1) { let c = n; for (let k = 0; k < 8; k += 1) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; } return table; })();
function crc32(bytes) { let crc = 0xffffffff; for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8); return (crc ^ 0xffffffff) >>> 0; }
function u16(value) { return [value & 255, (value >>> 8) & 255]; }
function u32(value) { return [value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255]; }
function zipStored(entries) {
  const encoder = new TextEncoder(); const chunks = []; const central = []; let offset = 0;
  for (const [name, content] of entries) {
    const nameBytes = encoder.encode(name); const data = encoder.encode(content); const crc = crc32(data);
    const local = new Uint8Array([...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(nameBytes.length), ...u16(0), ...nameBytes, ...data]);
    chunks.push(local);
    central.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(nameBytes.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset), ...nameBytes]));
    offset += local.length;
  }
  const centralBytes = central.reduce((all, part) => { const next = new Uint8Array(all.length + part.length); next.set(all); next.set(part, all.length); return next; }, new Uint8Array());
  const body = chunks.reduce((all, part) => { const next = new Uint8Array(all.length + part.length); next.set(all); next.set(part, all.length); return next; }, new Uint8Array());
  const end = new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entries.length), ...u16(entries.length), ...u32(centralBytes.length), ...u32(body.length), ...u16(0)]);
  const result = new Uint8Array(body.length + centralBytes.length + end.length); result.set(body); result.set(centralBytes, body.length); result.set(end, body.length + centralBytes.length); return result;
}

export function buildXlsx(rows) {
  const headers = EXPORT_COLUMNS.map(([label]) => label);
  const allRows = [headers, ...rows.map((row) => EXPORT_COLUMNS.map(([, key]) => row[key]))];
  const sheetRows = allRows.map((row, rowIndex) => `<row r="${rowIndex + 1}">${row.map((value, colIndex) => { const ref = `${String.fromCharCode(65 + colIndex)}${rowIndex + 1}`; const text = xmlEscape(displayValue(value)); return `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`; }).join('')}</row>`).join('');
  const sheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="통합 대시보드" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const types = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const workbookRels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
  return zipStored([['[Content_Types].xml', types], ['_rels/.rels', rels], ['xl/workbook.xml', workbook], ['xl/_rels/workbook.xml.rels', workbookRels], ['xl/worksheets/sheet1.xml', sheet]]);
}

export function downloadBlob(bytes, filename, mime) {
  const blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = filename; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function downloadDashboard(records, thresholds, format) {
  const rows = buildDashboardRows(records, thresholds);
  if (format === 'csv') downloadBlob(toCsv(rows), 'govflow-dashboard-v0.4.csv', 'text/csv;charset=utf-8');
  else downloadBlob(buildXlsx(rows), 'govflow-dashboard-v0.4.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  return rows.length;
}

export { EXPORT_COLUMNS };
