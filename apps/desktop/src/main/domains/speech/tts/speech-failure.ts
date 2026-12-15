import type { SpeechDriverKind, SpeechFailureReason } from '@linetest/contracts';

const MINIMAX_NUMERIC_REASONS = new Map<number, SpeechFailureReason>([
  [1004, 'auth'],
  [2049, 'auth'],
  [1008, 'quota'],
  [2053, 'quota'],
  [2056, 'quota'],
  [1002, 'rate_limit'],
  [1039, 'rate_limit'],
  [1041, 'rate_limit'],
  [1045, 'rate_limit'],
  [2045, 'rate_limit'],
  [2046, 'rate_limit'],
  [2047, 'rate_limit'],
  [1042, 'invalid_input'],
  [2013, 'invalid_input'],
  [20132, 'invalid_input'],
  [2014, 'invalid_input'],
  [2022, 'invalid_input'],
  [2042, 'invalid_input'],
  [2043, 'invalid_input'],
  [2054, 'invalid_input'],
  [1001, 'network'],
  [1024, 'server'],
  [1033, 'server'],
]);

// 旧版 JSON 和新版流式响应使用不同的业务码。
const DOUBAO_NUMERIC_REASONS = new Map<number, SpeechFailureReason>([
  [3001, 'invalid_input'],
  [3006, 'invalid_input'],
  [3010, 'invalid_input'],
  [3011, 'invalid_input'],
  [45000000, 'invalid_input'],
  [45000001, 'invalid_input'],
  [45002000, 'invalid_input'],
  [45002001, 'invalid_input'],
  [3003, 'rate_limit'],
  [3030, 'network'],
  [3032, 'network'],
  [3005, 'server'],
  [3031, 'server'],
  [55000000, 'server'],
]);

const STRING_CODE_REASONS = new Map<string, SpeechFailureReason>([
  ['invalid_api_key', 'auth'],
  ['InvalidApiKey', 'auth'],
  ['UNAUTHENTICATED', 'auth'],
  ['insufficient_quota', 'quota'],
  ['quota_exceeded', 'quota'],
  ['Arrearage', 'quota'],
  ['AllocationQuota.FreeTierOnly', 'quota'],
  ['rate_limit_exceeded', 'rate_limit'],
  ['too_many_concurrent_requests', 'rate_limit'],
  ['Throttling', 'rate_limit'],
  ['voice_not_found', 'invalid_input'],
  ['model_not_found', 'invalid_input'],
  ['InvalidParameter', 'invalid_input'],
  ['INVALID_ARGUMENT', 'invalid_input'],
]);

const HTTP_STATUS_REASONS = new Map<number, SpeechFailureReason>([
  [400, 'invalid_input'],
  [401, 'auth'],
  [402, 'quota'],
  [403, 'auth'],
  [408, 'network'],
  [422, 'invalid_input'],
  [429, 'rate_limit'],
]);

function numericDriverReason(
  driver: SpeechDriverKind,
  code: number,
): SpeechFailureReason | undefined {
  if (driver === 'minimax_tts') return MINIMAX_NUMERIC_REASONS.get(code);
  if (driver === 'doubao_tts') return DOUBAO_NUMERIC_REASONS.get(code);
  return undefined;
}

/** 厂商业务码优先于通用 HTTP 状态。例如 MiniMax 鉴权失败仍返回 200，额度不足也可能返回 401 或 429。 */
export function speechFailureReason(
  driver: SpeechDriverKind,
  status: number,
  code?: unknown,
): SpeechFailureReason {
  if (typeof code === 'number') {
    const mapped = numericDriverReason(driver, code);
    if (mapped) return mapped;
  }
  if (typeof code === 'string') {
    const mapped = STRING_CODE_REASONS.get(code);
    if (mapped) return mapped;
  }
  return HTTP_STATUS_REASONS.get(status) ?? (status >= 500 ? 'server' : 'other');
}
