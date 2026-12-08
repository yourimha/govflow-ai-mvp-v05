import { parseUploadedFile, standardizeUploadedRows, detectDuplicateProjects } from './file-import.mjs';
import { calculateExecutionRate, validateRecord, compareRecords, buildHistoryEntry, classifyExecutionRate, DEFAULT_EXECUTION_THRESHOLDS, validateThresholds } from './analytics.mjs';
import { downloadDashboard } from './export.mjs';

const FIELD_LABELS = {
  projectId: '사업번호', projectName: '사업명', managingAgency: '관리기관',
  totalBudget: '총예산', executedAmount: '집행액', remainingAmount: '잔액',
  grantAmount: '교부 결정액', asOfDate: '데이터 기준일'
};
const MONEY_FIELDS = new Set(['totalBudget', 'executedAmount', 'remainingAmount', 'grantAmount']);
const HISTORY_KEY = 'govflow-ai-mvp-v0.4-file-history';
const THRESHOLDS_KEY = 'govflow-ai-mvp-v0.4-execution-thresholds';
let pending = null;
let uploadRecords = [];
let uploadHistory = [];
let executionThresholds = { ...DEFAULT_EXECUTION_THRESHOLDS };

const $ = (id) => document.getElementById(id);
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const money = (value) => value == null ? '정보 없음' : `₩${Number(value).toLocaleString('ko-KR')}`;

function loadState() {
  try {
    const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    uploadHistory = Array.isArray(parsed) ? parsed : [];
    uploadRecords = uploadHistory.flatMap((entry) => entry.records || []);
  } catch (_) { uploadHistory = []; uploadRecords = []; }
}

function saveState() {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(uploadHistory.slice(-30)));
}

function loadThresholds() {
  try { return validateThresholds(JSON.parse(localStorage.getItem(THRESHOLDS_KEY) || '{}')); } catch (_) { return { ...DEFAULT_EXECUTION_THRESHOLDS }; }
}

function saveThresholds() {
  localStorage.setItem(THRESHOLDS_KEY, JSON.stringify(executionThresholds));
}

function renderExecutionAnalysis() {
  window.govFlowExecutionThresholds = () => ({ ...executionThresholds });
  if (!$('lowThreshold')) return;
  $('lowThreshold').value = executionThresholds.low;
  $('overThreshold').value = executionThresholds.over;
  $('thresholdSummary').textContent = `저조 ${executionThresholds.low}% 미만 · 정상 ${executionThresholds.low}% 이상 ${executionThresholds.over}% 이하 · 초과 ${executionThresholds.over}% 초과`;
}

function applyThresholds() {
  try {
    executionThresholds = validateThresholds({ low: $('lowThreshold').value, over: $('overThreshold').value });
    saveThresholds(); renderExecutionAnalysis();
    if (typeof window.renderGovFlowDashboard === 'function') window.renderGovFlowDashboard();
    $('thresholdStatus').textContent = '집행률 기준을 저장했습니다.';
  } catch (error) { $('thresholdStatus').textContent = error.message; }
}

function exportDashboard(format) {
  if (typeof window.govFlowDashboardRecords !== 'function') { $('thresholdStatus').textContent = '먼저 3개 시스템 데이터를 수집해 주세요.'; return; }
  const records = window.govFlowDashboardRecords();
  if (!records.length) { $('thresholdStatus').textContent = '내보낼 사업 데이터가 없습니다.'; return; }
  downloadDashboard(records, executionThresholds, format);
  $('thresholdStatus').textContent = `${records.length}건을 ${format.toUpperCase()}로 다운로드했습니다.`;
}

function selectHtml(id, label, headers, selected = '') {
  const options = ['<option value="">연결하지 않음</option>', ...headers.map((header) => `<option value="${escapeHtml(header)}" ${header === selected ? 'selected' : ''}>${escapeHtml(header)}</option>`)].join('');
  return `<label class="mapping-item"><span>${label}</span><select data-map="${id}">${options}</select></label>`;
}

function renderMapping() {
  if (!pending) { $('mappingArea').className = 'mapping-area empty'; $('mappingArea').textContent = '파일을 읽으면 관리시스템과 원본 열 매핑을 선택할 수 있습니다.'; return; }
  $('mappingArea').className = 'mapping-area';
  $('mappingArea').innerHTML = `<div class="mapping-grid">
    <label class="mapping-item"><span>관리시스템 <b class="required">필수</b></span><select id="sourceSystem"><option value="">선택해 주세요</option><option>IRIS</option><option>RCMS</option><option>e나라도움</option></select></label>
    <label class="mapping-item"><span>금액 단위 <b class="required">명시</b></span><select id="amountUnit"><option value="won">원 (변환 없음)</option><option value="thousand">천원 (×1,000)</option><option value="million">백만원 (×1,000,000)</option></select></label>
    ${Object.entries(FIELD_LABELS).map(([field, label]) => selectHtml(field, `${label}${MONEY_FIELDS.has(field) ? ' (원본 열)' : ''}`, pending.headers)).join('')}
  </div>
  <p class="info">열 매핑은 자동 적용하지 않습니다. 원본 의미가 같은 열만 직접 연결하세요. 금액 단위도 원본 파일 기준으로 명시해 주세요.</p>
  <button id="standardizeFile" class="button" type="button">선택한 매핑으로 표준화하여 추가</button>`;
  $('standardizeFile').addEventListener('click', standardizePending);
}

async function readSelectedFile() {
  const file = $('fileInput').files?.[0];
  if (!file) { $('fileStatus').textContent = '먼저 .xlsx 또는 .csv 파일을 선택해 주세요.'; return; }
  $('readFile').disabled = true;
  $('fileStatus').textContent = `${file.name}을(를) 읽는 중…`;
  try {
    pending = await parseUploadedFile(file);
    $('fileStatus').textContent = `${file.name} 읽기 성공 · ${pending.rows.length}행 · 열 ${pending.headers.length}개`;
    renderMapping();
  } catch (error) {
    pending = null; renderMapping();
    $('fileStatus').textContent = `읽기 실패: ${error.message}`;
  } finally { $('readFile').disabled = false; }
}

function standardizePending() {
  const sourceSystem = $('sourceSystem').value;
  if (!sourceSystem) { $('fileStatus').textContent = '관리시스템을 선택해 주세요.'; return; }
  const mapping = Object.fromEntries(Object.keys(FIELD_LABELS).map((field) => [field, $('mappingArea').querySelector(`[data-map="${field}"]`).value]));
  const records = standardizeUploadedRows({ ...pending, sourceSystem, amountUnit: $('amountUnit').value, mapping });
  const entry = { timestamp: new Date().toISOString(), fileName: pending.fileName, fileType: pending.fileType, sourceSystem, records };
  uploadHistory = [...uploadHistory, entry]; uploadRecords = [...uploadRecords, ...records]; saveState();
  $('fileStatus').textContent = `${pending.fileName} 표준화 완료 · ${records.length}건 추가`;
  pending = null; $('fileInput').value = ''; renderMapping(); renderUploadRecords();
}

function renderUploadRecords() {
  if (!uploadRecords.length) { $('uploadRecords').className = 'empty'; $('uploadRecords').textContent = '표준화한 파일 결과가 여기에 표시됩니다.'; $('uploadHistory').className = 'empty'; $('uploadHistory').textContent = '파일 업로드 이력이 없습니다.'; return; }
  const duplicates = new Set(detectDuplicateProjects(uploadRecords).map((group) => group.projectId));
  $('uploadRecords').className = 'table-wrap';
  $('uploadRecords').innerHTML = `<table class="upload-table"><thead><tr><th>출처 파일</th><th>관리시스템</th><th>사업번호</th><th>사업명</th><th>관리기관</th><th>총예산</th><th>집행액</th><th>잔액</th><th>교부 결정액</th><th>집행률</th><th>기준일</th><th>상태</th></tr></thead><tbody>${uploadRecords.map((record) => {
    const problems = record.warnings || [];
    const duplicate = record.projectId && duplicates.has(record.projectId);
    const status = [...problems, ...(duplicate ? ['동일 사업번호가 다른 업로드 결과에도 존재합니다. 자동 합산하지 않았습니다.'] : [])];
    return `<tr><td>${escapeHtml(record.dataSource)}</td><td>${escapeHtml(record.sourceSystem)}</td><td>${escapeHtml(record.projectId) || '정보 없음'}</td><td>${escapeHtml(record.projectName) || '정보 없음'}</td><td>${escapeHtml(record.managingAgency) || '정보 없음'}</td><td>${money(record.totalBudget)}</td><td>${money(record.executedAmount)}</td><td>${money(record.remainingAmount)}</td><td>${money(record.grantAmount)}</td><td>${record.executionRate == null ? '계산 불가' : `${record.executionRate.toFixed(1)}%`}</td><td>${escapeHtml(record.asOfDate) || '정보 없음'}</td><td class="${status.length ? 'warn' : 'ok'}">${status.length ? escapeHtml(status.join(' · ')) : '정상'}</td></tr>`;
  }).join('')}</tbody></table>`;
  $('uploadHistory').className = 'history-upload';
  $('uploadHistory').innerHTML = `<h3>파일 업로드 이력</h3><ul>${uploadHistory.slice().reverse().map((entry) => `<li>${escapeHtml(entry.fileName)} · ${escapeHtml(entry.sourceSystem)} · ${entry.records.length}건 · ${new Date(entry.timestamp).toLocaleString('ko-KR')}</li>`).join('')}</ul>`;
}

$('readFile').addEventListener('click', readSelectedFile);
$('applyThresholds').addEventListener('click', applyThresholds);
$('downloadXlsx').addEventListener('click', () => exportDashboard('xlsx'));
$('downloadCsv').addEventListener('click', () => exportDashboard('csv'));
executionThresholds = loadThresholds();
renderExecutionAnalysis();
loadState(); renderUploadRecords();
