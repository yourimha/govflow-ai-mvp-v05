const SOURCE_FILES = {
  iris: './mock-iris.html',
  rcms: './mock-rcms.html',
  enaradoom: './mock-enarodoum.html'
};

function cleanText(value) {
  return String(value ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseWithDomParser(html, source) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const fields = {};
  const nodes = doc.querySelectorAll('[data-field]');
  nodes.forEach((node) => {
    fields[node.dataset.field] = cleanText(node.textContent);
  });
  return { source, fields, fetchedAt: new Date().toISOString() };
}

function parseWithRegex(html, source) {
  const fields = {};
  const fieldPattern = /<([a-z0-9]+)\b[^>]*data-field=["']([^"']+)["'][^>]*>([\s\S]*?)<\/\1>/gi;
  for (const match of html.matchAll(fieldPattern)) fields[match[2]] = cleanText(match[3]);
  return { source, fields, fetchedAt: new Date().toISOString() };
}

export function parseSourceHtml(html, source) {
  if (!SOURCE_FILES[source]) throw new Error(`지원하지 않는 데이터 원천: ${source}`);
  return typeof DOMParser !== 'undefined'
    ? parseWithDomParser(html, source)
    : parseWithRegex(html, source);
}

function money(value) {
  if (value == null || value === '') return null;
  const digits = String(value).replace(/[^0-9-]/g, '');
  return digits ? Number(digits) : null;
}

function value(fields, ...names) {
  for (const name of names) if (fields[name]) return fields[name];
  return null;
}

export function standardizeRecord(raw) {
  const f = raw.fields || {};
  const source = raw.source;
  const totalBudget = source === 'rcms' ? money(f.total_budget) : null;
  const grantAmount = source === 'enaradoom' ? money(f.grant_amount) : null;
  const executedAmount = source === 'rcms' ? money(f.executed_amount) : null;
  const remainingAmount = source === 'rcms' ? money(f.remaining_amount) : null;
  let amountBasis = '원본에 해당 항목 없음';
  if (source === 'rcms') amountBasis = '협약 예산 기준';
  if (source === 'enaradoom') amountBasis = '교부 결정액(총예산과 별도)';

  return {
    source,
    sourceLabel: { iris: 'IRIS', rcms: 'RCMS', enaradoom: 'e나라도움' }[source],
    projectId: value(f, 'project_id'),
    projectName: value(f, 'project_name'),
    managingAgency: value(f, 'managing_agency', 'organization'),
    status: value(f, 'status'),
    totalBudget,
    totalBudgetDisplay: totalBudget == null ? '정보 없음' : `₩${totalBudget.toLocaleString('ko-KR')}`,
    grantAmount,
    grantAmountDisplay: grantAmount == null ? '정보 없음' : `₩${grantAmount.toLocaleString('ko-KR')}`,
    executedAmount,
    executedAmountDisplay: executedAmount == null ? '정보 없음' : `₩${executedAmount.toLocaleString('ko-KR')}`,
    remainingAmount,
    remainingAmountDisplay: remainingAmount == null ? '정보 없음' : `₩${remainingAmount.toLocaleString('ko-KR')}`,
    amountBasis,
    rawFields: f,
    fetchedAt: raw.fetchedAt
  };
}

export async function collectSource(source, fetchImpl = fetch) {
  const response = await fetchImpl(`${SOURCE_FILES[source]}?t=${Date.now()}`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`${source} 페이지를 읽지 못했습니다 (${response.status})`);
  return standardizeRecord(parseSourceHtml(await response.text(), source));
}

export { SOURCE_FILES };

if (typeof window !== 'undefined') window.GovFlowCollector = { collectSource, parseSourceHtml, standardizeRecord, SOURCE_FILES };
