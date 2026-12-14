import type { SpeechDriverKind, SpeechFailureReason } from '@linetest/contracts';

/** 厂商业务码优先于通用 HTTP 状态。例如 MiniMax 鉴权失败仍返回 200，额度不足也可能返回 401 或 429。 */
export function speechFailureReason(
  driver: SpeechDriverKind,
  status: number,
  code?: unknown,
): SpeechFailureReason {
  if (driver === 'minimax_tts' && typeof code === 'number') {
    if ([1004, 2049].includes(code)) return 'auth';
    if ([1008, 2053, 2056].includes(code)) return 'quota';
    if ([1002, 1039, 1041, 1045, 2045, 2046, 2047].includes(code)) return 'rate_limit';
    if ([1042, 2013, 20132, 2014, 2022, 2042, 2043, 2054].includes(code)) return 'invalid_input';
    if (code === 1001) return 'network';
    if ([1024, 1033].includes(code)) return 'server';
  }
  if (driver === 'doubao_tts' && typeof code === 'number') {
    // 旧版 JSON 和新版流式响应使用不同的业务码。
    if ([3001, 3006, 3010, 3011, 45000000, 45000001, 45002000, 45002001].includes(code))
      return 'invalid_input';
    if (code === 3003) return 'rate_limit';
    if (code === 3030 || code === 3032) return 'network';
    if ([3005, 3031, 55000000].includes(code)) return 'server';
  }
  if (typeof code === 'string') {
    switch (code) {
      case 'invalid_api_key':
      case 'InvalidApiKey':
      case 'UNAUTHENTICATED':
        return 'auth';
      case 'insufficient_quota':
      case 'quota_exceeded':
      case 'Arrearage':
      case 'AllocationQuota.FreeTierOnly':
        return 'quota';
      case 'rate_limit_exceeded':
      case 'too_many_concurrent_requests':
      case 'Throttling':
        return 'rate_limit';
      case 'voice_not_found':
      case 'model_not_found':
      case 'InvalidParameter':
      case 'INVALID_ARGUMENT':
        return 'invalid_input';
    }
  }
  if (status === 401 || status === 403) return 'auth';
  if (status === 402) return 'quota';
  if (status === 429) return 'rate_limit';
  if (status === 400 || status === 422) return 'invalid_input';
  if (status === 408) return 'network';
  return status >= 500 ? 'server' : 'other';
}
