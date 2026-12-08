import { calculateExecutionRate, classifyExecutionRate, validateRecord } from './analytics.mjs';

export function buildAgentBrief(records = [], thresholds = { low: 50, over: 100 }) {
  const items = [];
  const safe = Array.isArray(records) ? records : [];
  for (const record of safe) {
    const label = record.sourceLabel || record.source || '데이터 원천';
    if (record.error) {
      items.push({ priority: '높음', type: '수집 실패', target: label, action: '원본 모의 화면과 수집 상태를 확인한 뒤 다시 수집하세요.', evidence: record.error.message || '수집 오류' });
      continue;
    }
    const warnings = validateRecord(record);
    const rate = calculateExecutionRate(record);
    const assessment = classifyExecutionRate(rate, thresholds);
    if (warnings.length) {
      for (const warning of warnings) {
        items.push({ priority: warning.level === 'error' ? '높음' : '중간', type: warning.message, target: label, action: warning.code === 'over_budget' ? '집행액·예산 원본과 금액 단위를 재확인하세요.' : '필수 식별자와 원본 열 매핑을 확인하세요.', evidence: warning.detail || warning.message });
      }
    }
    if (assessment.key === 'low') items.push({ priority: '중간', type: '저조 집행', target: label, action: `집행 지연 사유와 잔여 예산을 확인하고 후속 조치를 기록하세요. (현재 ${rate.toFixed(1)}%)`, evidence: '사용자 설정 집행률 기준 적용' });
    if (assessment.key === 'over') items.push({ priority: '높음', type: '초과 집행', target: label, action: '집행액·협약 예산 및 변경 승인 여부를 즉시 대조하세요.', evidence: `현재 집행률 ${rate.toFixed(1)}%` });
    if (assessment.key === 'unknown') items.push({ priority: '확인 필요', type: '집행률 계산 불가', target: label, action: '총예산과 집행액의 원본 존재 여부 및 매핑을 확인하세요.', evidence: record.amountBasis || '금액 정보 부족' });
  }
  if (!items.length) items.push({ priority: '낮음', type: '특이사항 없음', target: '전체 수집 결과', action: '현재 모의 데이터 기준 추가 조치가 없습니다. 다음 수집 시 변경 감지를 확인하세요.', evidence: '규칙 기반 점검 완료' });
  const counts = items.reduce((out, item) => { out[item.priority] = (out[item.priority] || 0) + 1; return out; }, {});
  return { generatedAt: new Date().toISOString(), mode: 'local-rule-agent', summary: `${safe.length}건을 점검해 ${items.length}개 후속 항목을 제안했습니다.`, counts, items };
}

if (typeof window !== 'undefined') window.GovFlowAgent = { buildAgentBrief };
