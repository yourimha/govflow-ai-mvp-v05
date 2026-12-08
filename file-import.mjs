const MONEY_FIELDS = [
  ['totalBudget', '총예산'],
  ['executedAmount', '집행액'],
  ['remainingAmount', '잔액'],
  ['grantAmount', '교부 결정액']
];

const UNIT_MULTIPLIERS = { won: 1, thousand: 1000, million: 1000000 };
const SOURCE_LABELS = { IRIS: 'IRIS', RCMS: 'RCMS', 'e나라도움': 'e나라도움' };

export function parseCsv(text) {
  const input = String(text ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') { cell += '"'; i += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === ',') { row.push(cell); cell = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[i + 1] === '\n') i += 1;
      row.push(cell); cell = '';
      if (row.some((value) => value.trim() !== '')) rows.push(row);
      row = [];
    } else cell += char;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    if (row.some((value) => value.trim() !== '')) rows.push(row);
  }
  const headers = (rows.shift() || []).map((value) => value.trim());
  return { headers, rows: rows.map((values) => headers.map((_, index) => values[index] ?? '')) };
}

export function parseAmount(value, unit = 'won') {
  if (value == null || String(value).trim() === '') return null;
  const source = String(value).trim().replace(/₩|원|\s/g, '').replace(/,/g, '');
  const negative = /^\(.*\)$/.test(source);
  const normalized = source.replace(/^\(|\)$/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(normalized)) return null;
  const number = Number(normalized) * (negative ? -1 : 1);
  return Number.isFinite(number) ? number * (UNIT_MULTIPLIERS[unit] ?? NaN) : null;
}

function valueAt(row, headers, columnName) {
  if (!columnName) return '';
  const index = headers.indexOf(columnName);
  return index < 0 ? '' : String(row[index] ?? '').trim();
}

function displayAmount(value) {
  return value == null ? '정보 없음' : `₩${value.toLocaleString('ko-KR')}`;
}

export function standardizeUploadedRows({ fileName, sourceSystem, amountUnit = 'won', headers, rows, mapping }) {
  return rows.map((row, rowIndex) => {
    const warnings = [];
    const projectId = valueAt(row, headers, mapping.projectId) || null;
    const projectName = valueAt(row, headers, mapping.projectName) || null;
    if (!projectId) warnings.push(`행 ${rowIndex + 2}: 사업번호 누락`);
    if (!projectName) warnings.push(`행 ${rowIndex + 2}: 사업명 누락`);
    const record = {
      source: `file:${fileName}`,
      sourceLabel: SOURCE_LABELS[sourceSystem] || sourceSystem,
      sourceType: 'file',
      sourceSystem,
      dataSource: fileName,
      projectId,
      projectName,
      managingAgency: valueAt(row, headers, mapping.managingAgency) || null,
      totalBudget: null,
      executedAmount: null,
      remainingAmount: null,
      grantAmount: null,
      asOfDate: valueAt(row, headers, mapping.asOfDate) || null,
      rawFields: Object.fromEntries(headers.map((header, index) => [header, row[index] ?? ''])),
      warnings
    };
    for (const [field, label] of MONEY_FIELDS) {
      const column = mapping[field];
      const raw = valueAt(row, headers, column);
      if (!column || raw === '') continue;
      const amount = parseAmount(raw, amountUnit);
      if (amount == null) warnings.push(`행 ${rowIndex + 2}: ${label} 금액을 해석할 수 없음(원본: ${raw})`);
      else record[field] = amount;
    }
    if (record.totalBudget != null && record.executedAmount != null && record.totalBudget > 0) {
      record.executionRate = (record.executedAmount / record.totalBudget) * 100;
    } else record.executionRate = null;
    for (const [field] of MONEY_FIELDS) record[`${field}Display`] = displayAmount(record[field]);
    record.remainingAmountDisplay = displayAmount(record.remainingAmount);
    return record;
  });
}

export function detectDuplicateProjects(records) {
  const groups = new Map();
  for (const record of records) {
    if (!record.projectId) continue;
    if (!groups.has(record.projectId)) groups.set(record.projectId, []);
    groups.get(record.projectId).push(record.source || record.dataSource || 'unknown');
  }
  return [...groups.entries()]
    .filter(([, sources]) => sources.length > 1)
    .map(([projectId, sources]) => ({ projectId, sources }));
}

function xmlDecode(value) {
  return String(value ?? '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

function columnNumber(reference) {
  const letters = String(reference).match(/[A-Z]+/i)?.[0] || '';
  return [...letters.toUpperCase()].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') throw new Error('이 브라우저는 XLSX 압축 해제를 지원하지 않습니다. 최신 Chrome 또는 Edge를 사용해 주세요.');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function read16(view, offset) { return view.getUint16(offset, true); }
function read32(view, offset) { return view.getUint32(offset, true); }
function findEndOfCentralDirectory(view) {
  for (let offset = view.byteLength - 22; offset >= Math.max(0, view.byteLength - 65557); offset -= 1) {
    if (read32(view, offset) === 0x06054b50) return offset;
  }
  throw new Error('유효한 XLSX ZIP 구조를 찾지 못했습니다.');
}

async function unzipEntries(buffer) {
  const view = new DataView(buffer);
  const end = findEndOfCentralDirectory(view);
  const count = read16(view, end + 10);
  const directoryOffset = read32(view, end + 16);
  const entries = new Map();
  let cursor = directoryOffset;
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < count; i += 1) {
    if (read32(view, cursor) !== 0x02014b50) throw new Error('XLSX 중앙 디렉터리를 읽지 못했습니다.');
    const method = read16(view, cursor + 10);
    const compressedSize = read32(view, cursor + 20);
    const nameLength = read16(view, cursor + 28);
    const extraLength = read16(view, cursor + 30);
    const commentLength = read16(view, cursor + 32);
    const localOffset = read32(view, cursor + 42);
    const name = new TextDecoder().decode(bytes.slice(cursor + 46, cursor + 46 + nameLength));
    const localNameLength = read16(view, localOffset + 26);
    const localExtraLength = read16(view, localOffset + 28);
    const payload = bytes.slice(localOffset + 30 + localNameLength + localExtraLength, localOffset + 30 + localNameLength + localExtraLength + compressedSize);
    entries.set(name, method === 0 ? payload : await inflateRaw(payload));
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function parseSheetXml(xml, sharedStrings = []) {
  const rows = [];
  for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells = [];
    for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = cellMatch[1];
      const body = cellMatch[2];
      const ref = attrs.match(/\br="([A-Z]+\d+)"/)?.[1];
      const index = columnNumber(ref || `${String.fromCharCode(65 + cells.length)}1`);
      const inline = body.match(/<t[^>]*>([\s\S]*?)<\/t>/)?.[1];
      const rawValue = inline != null ? xmlDecode(inline) : (body.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? '');
      const value = /\bt="s"/.test(attrs) ? (sharedStrings[Number(rawValue)] ?? rawValue) : rawValue;
      cells[index] = xmlDecode(value);
    }
    rows.push(cells.map((value) => value ?? ''));
  }
  const headers = (rows.shift() || []).map((value) => String(value).trim());
  return { headers, rows: rows.filter((row) => row.some((value) => String(value).trim() !== '')) };
}

export async function parseXlsx(arrayBuffer) {
  const entries = await unzipEntries(arrayBuffer);
  const sheetEntry = [...entries.keys()].find((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name));
  if (!sheetEntry) throw new Error('XLSX에서 첫 번째 시트 데이터를 찾지 못했습니다.');
  const sharedStrings = [];
  const sharedEntry = entries.get('xl/sharedStrings.xml');
  if (sharedEntry) {
    const xml = new TextDecoder().decode(sharedEntry);
    for (const item of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      sharedStrings.push(xmlDecode([...item[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((match) => match[1]).join('')));
    }
  }
  return parseSheetXml(new TextDecoder().decode(entries.get(sheetEntry)), sharedStrings);
}

export async function parseUploadedFile(file) {
  const name = String(file?.name || '');
  if (/\.csv$/i.test(name)) return { ...parseCsv(await file.text()), fileName: name, fileType: 'csv' };
  if (/\.xlsx$/i.test(name)) return { ...(await parseXlsx(await file.arrayBuffer())), fileName: name, fileType: 'xlsx' };
  throw new Error('지원하지 않는 형식입니다. .xlsx 또는 .csv 파일만 선택해 주세요.');
}

if (typeof window !== 'undefined') window.GovFlowFileImport = { parseCsv, parseAmount, standardizeUploadedRows, detectDuplicateProjects, parseXlsx, parseUploadedFile };
