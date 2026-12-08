const COMPARED_FIELDS = [
  ['projectName', '사업명'],
  ['totalBudget', '총예산(표준)'],
  ['grantAmount', '교부 결정액'],
  ['executedAmount', '집행액'],
  ['remainingAmount', '잔액'],
  ['managingAgency', '관리기관']
];

export function calculateExecutionRate(record) {
  if (record?.totalBudget == null || record?.executedAmount == null || record.totalBudget <= 0) return null;
  return (record.executedAmount / record.totalBudget) * 100;
}

export function validateRecord(record) {
  if (record?.error) return [{ code: 'collection_failed', level: 'error', message: '수집 자체가 실패했습니다.', detail: record.error.message }];
  const warnings = [];
  if (!record || !record.rawFields || Object.keys(record.rawFields).length === 0) {
    warnings.push({ code: 'no_data', level: 'warning', message: '페이지에 수집할 데이터가 없습니다.' });
    return warnings;
  }
  for (const [field, label] of [['projectId', '사업번호'], ['projectName', '사업명']]) {
    if (!record[field]) warnings.push({ code: 'missing_required', field, level: 'warning', message: `${label}이(가) 누락되었습니다.` });
  }
  if (record.totalBudget != null && record.executedAmount != null && record.executedAmount > record.totalBudget) {
    warnings.push({ code: 'over_budget', level: 'error', message: '집행액이 예산을 초과했습니다.', values: { budget: record.totalBudget, executed: record.executedAmount } });
  }
  return warnings;
}

export function compareRecords(previous, current) {
  if (!previous || !current) return [];
  return COMPARED_FIELDS
    .filter(([field]) => previous[field] !== current[field])
    .map(([field, label]) => ({ field, label, before: previous[field] ?? null, after: current[field] ?? null }));
}

export function buildHistoryEntry(timestamp, records, changes, hasPrevious = false) {
  const failed = records.filter((record) => record.error).length;
  return {
    timestamp,
    status: failed === records.length ? 'failure' : failed ? 'partial' : 'success',
    kind: hasPrevious ? 'update' : 'initial',
    successCount: records.length - failed,
    totalCount: records.length,
    changes,
    records
  };
}

export const DEFAULT_EXECUTION_THRESHOLDS = Object.freeze({ low: 50, over: 100 });

export function validateThresholds(input = DEFAULT_EXECUTION_THRESHOLDS) {
  const low = Number(input.low);
  const over = Number(input.over);
  if (!Number.isFinite(low) || low < 0) throw new Error('저조 기준은 0 이상 숫자여야 합니다.');
  if (!Number.isFinite(over) || over <= low) throw new Error('초과 기준은 저조 기준보다 큰 숫자여야 합니다.');
  return { low, over };
}

export function classifyExecutionRate(rate, input = DEFAULT_EXECUTION_THRESHOLDS) {
  const thresholds = validateThresholds(input);
  if (rate == null || !Number.isFinite(Number(rate))) return { key: 'unknown', label: '계산 불가', level: 'info' };
  const value = Number(rate);
  if (value < thresholds.low) return { key: 'low', label: '저조 집행', level: 'warning' };
  if (value > thresholds.over) return { key: 'over', label: '초과 집행', level: 'error' };
  return { key: 'normal', label: '정상 집행', level: 'ok' };
}

export { COMPARED_FIELDS };
