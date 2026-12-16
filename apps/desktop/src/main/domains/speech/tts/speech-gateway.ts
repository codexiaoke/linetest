import { speechFailureMessage, type SpeechProfile } from '@linetest/contracts';
import { cleanNarrationWav } from '../../../infra/media/wav.js';
import { boundedHttp } from './providers/http-client.js';
import { getSpeechProvider } from './providers/index.js';
import {
  pcm16ToWav,
  readJsonPath,
  SpeechGatewayError,
  type SpeechGatewayDependencies,
  type SpeechProviderRequest,
  type SpeechSynthesisRequest,
  type SpeechSynthesisResult,
} from './providers/types.js';
import {
  applyPronunciation,
  canExposeSpeechProfileToAcp,
  hasSpeechExtraSecrets,
  isSpeechProfileConfigured,
  prepareReadingText,
  redactSecretText,
  speechProfileEndpointOrigin,
  summarizeBaseUrl,
  summarizeSpeechProfile,
  summarizeSpeechProfileForAcp,
} from './speech-secrets.js';

export {
  applyPronunciation,
  canExposeSpeechProfileToAcp,
  hasSpeechExtraSecrets,
  pcm16ToWav,
  prepareReadingText,
  readJsonPath,
  redactSecretText,
  SpeechGatewayError,
  speechProfileEndpointOrigin,
  summarizeBaseUrl,
  summarizeSpeechProfile,
  summarizeSpeechProfileForAcp,
  type SpeechGatewayDependencies,
  type SpeechSynthesisRequest,
  type SpeechSynthesisResult,
};

function sanitizeWavOutput(result: SpeechSynthesisResult): SpeechSynthesisResult {
  // 所有驱动共享出口，只允许校验并重建的 PCM 样本进入试听和缓存。
  try {
    return { ...result, wav: cleanNarrationWav(result.wav).wav };
  } catch {
    throw new SpeechGatewayError('语音服务没有返回有效的 16 位 PCM WAV');
  }
}

function isTimeoutAbort(signal: AbortSignal | undefined): boolean {
  return Boolean(
    signal?.aborted && signal.reason instanceof Error && signal.reason.name === 'TimeoutError',
  );
}

function formatGatewayFailureMessage(
  driver: SpeechProfile['driver'],
  reason: SpeechGatewayError['reason'],
  failure: SpeechGatewayError | undefined,
  timeout: boolean,
): string {
  const useCustomMessage = reason === 'other' || (timeout && Boolean(failure));
  return useCustomMessage
    ? (failure?.message ?? '语音合成失败') + '。'
    : speechFailureMessage(driver, reason);
}

function buildExposedGatewayError(
  error: unknown,
  profile: SpeechProfile,
  signal: AbortSignal | undefined,
): Error {
  const timeout = isTimeoutAbort(signal);
  // 取消原因可能包含平台凭据，不挂接原始 cause。
  if (signal?.aborted && !timeout) return new Error('语音合成已取消');
  // 仅保留宿主产生的错误说明，第三方异常和外部中止原因均不直接进入导演回执。
  const cause: unknown = timeout ? signal?.reason : error;
  const failure = cause instanceof SpeechGatewayError ? cause : undefined;
  const reason = timeout ? 'network' : (failure?.reason ?? 'other');
  const message = formatGatewayFailureMessage(profile.driver, reason, failure, timeout);
  const advice = '请用户在「设置 → 配音」中检查配置并试听。';
  const exposed = new SpeechGatewayError(redactSecretText(message + advice, profile), reason);
  if (timeout) exposed.name = 'TimeoutError';
  return exposed;
}

function validateSynthesisRequest(
  profile: SpeechProfile,
  text: string,
  speed: number,
  pitch: number | undefined,
): void {
  if (!text.trim()) throw new SpeechGatewayError('旁白文本为空');
  if (!profile.enabled) throw new SpeechGatewayError('语音配置已停用');
  if (!isSpeechProfileConfigured(profile)) throw new SpeechGatewayError('语音配置缺少必要参数');
  if (!Number.isFinite(speed) || speed < 0.5 || speed > 2)
    throw new SpeechGatewayError('语音倍速必须在 0.5 到 2 之间');
  if (pitch !== undefined && (!Number.isInteger(pitch) || pitch < -12 || pitch > 12))
    throw new SpeechGatewayError('语音音调必须在 -12 到 12 之间');
}

function buildProviderRequest(request: SpeechSynthesisRequest): SpeechProviderRequest {
  const { profile } = request;
  const requestSpeed =
    profile.driver === 'mcp_speech' ? undefined : (request.speed ?? profile.speed);
  return {
    ...request,
    voice: request.voice ?? profile.voice ?? '',
    speed: requestSpeed ?? 1,
    requestSpeed,
    emotion: request.emotion?.trim() || profile.emotion?.trim() || undefined,
    pitch: request.pitch,
  };
}

/** 只在此处将服务和本机错误转成可展示信息，避免响应、命令参数或错误原因带出凭据。 */
export async function synthesizeWithSpeechGateway(
  request: SpeechSynthesisRequest,
  deps: SpeechGatewayDependencies = {},
): Promise<SpeechSynthesisResult> {
  const { profile, text, signal } = request;
  const req = buildProviderRequest(request);
  const fetchImpl = boundedHttp(
    deps.fetch ?? globalThis.fetch,
    deps.httpTimeoutMs ?? 60_000,
    profile.driver,
  );
  try {
    signal?.throwIfAborted();
    validateSynthesisRequest(profile, text, req.speed, req.pitch);
    const provider = getSpeechProvider(profile.driver);
    const result = await provider.synthesize(req, { fetchImpl, deps });
    signal?.throwIfAborted();
    return sanitizeWavOutput(result);
  } catch (error) {
    throw buildExposedGatewayError(error, profile, signal);
  }
}
