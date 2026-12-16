import type {
  NarrationWord,
  SpeechDriverKind,
  SpeechFailureReason,
  SpeechProfile,
} from '@linetest/contracts';
import type { McpSpeechConfig } from '../mcp-speech-client.js';

/** 网关统一返回 16 位 PCM WAV，词时间以本段音频起点为零点。 */
export type SpeechSynthesisResult = { wav: Uint8Array; words?: NarrationWord[] };

/** 一次合成只使用主进程提供的语音配置，调用方可覆盖音色、倍速、情感与音调。 */
export type SpeechSynthesisRequest = {
  text: string;
  profile: SpeechProfile;
  voice?: string | undefined;
  speed?: number | undefined;
  emotion?: string | undefined;
  pitch?: number | undefined;
  signal?: AbortSignal | undefined;
};

/** 离线引擎只接收模型标识和本次朗读参数，不能将带云端凭据的配置档交给推理进程。 */
export interface LocalModelSynthesisRequest {
  readonly modelId: string;
  readonly refAudioPath?: string;
  readonly refText?: string;
  readonly text: string;
  readonly voice?: string | undefined;
  readonly speed?: number | undefined;
  readonly language?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** 单测可用内存响应替代网络和本机子进程。 */
export interface SpeechGatewayDependencies {
  fetch?: typeof fetch;
  httpTimeoutMs?: number;
  /** 遇到上游 429 / 频控时的指数退避间隔（毫秒），默认 [1500, 3000, 6000]，单测可覆写。 */
  rateLimitDelaysMs?: readonly number[];
  localModelSynthesizer?: (req: LocalModelSynthesisRequest) => Promise<SpeechSynthesisResult>;
  mcpSynthesizer?: (
    text: string,
    config: McpSpeechConfig,
    signal?: AbortSignal,
  ) => Promise<SpeechSynthesisResult>;
}

/** 只携带宿主生成的说明与分类，禁止附带原始异常、响应内容或请求地址。 */
export class SpeechGatewayError extends Error {
  constructor(
    message: string,
    readonly reason: SpeechFailureReason = 'other',
  ) {
    super(message);
  }
}

export type SpeechProviderRequest = SpeechSynthesisRequest & {
  voice: string;
  speed: number;
  requestSpeed: number | undefined;
  emotion?: string | undefined;
  pitch?: number | undefined;
};

export interface SpeechProviderContext {
  fetchImpl: typeof fetch;
  deps: SpeechGatewayDependencies;
}

/** 语音合成驱动统一协议：各自负责端点解析、配置完整性判定与音频合成。 */
export interface SpeechProvider {
  readonly driver: SpeechDriverKind;
  readonly supportsTimestamps?: boolean;
  endpointOrigin(profile: SpeechProfile): string | undefined;
  isConfigured(profile: SpeechProfile): boolean;
  synthesize(
    req: SpeechProviderRequest,
    ctx: SpeechProviderContext,
  ): Promise<SpeechSynthesisResult>;
}

export const DEFAULT_SAMPLE_RATE = 24_000;
const UNSAFE_PATH_PARTS = new Set(['__proto__', 'prototype', 'constructor']);

/** 封装交错的有符号 little-endian PCM 样本，RIFF 大小和帧宽均按实际字节数写入。 */
export function pcm16ToWav(pcm: Uint8Array, sampleRate: number, channels = 1): Uint8Array {
  const blockAlign = channels * 2;
  if (
    !Number.isInteger(sampleRate) ||
    sampleRate <= 0 ||
    !Number.isInteger(channels) ||
    channels <= 0 ||
    blockAlign > 0xffff ||
    sampleRate * blockAlign > 0xffffffff ||
    pcm.length > 0xffffffff - 36 ||
    pcm.length % blockAlign !== 0
  )
    throw new SpeechGatewayError('PCM 采样率、声道数或样本长度无效');
  const wav = Buffer.alloc(44 + pcm.length);
  wav.write('RIFF');
  wav.writeUInt32LE(36 + pcm.length, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * blockAlign, 28);
  wav.writeUInt16LE(blockAlign, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(pcm.length, 40);
  wav.set(pcm, 44);
  return wav;
}

/** 只读取 JSON 自有数据属性，拒绝原型链键及 getter。数组元素可用数字段访问。 */
export function readJsonPath(root: unknown, path: string): unknown {
  let value = root;
  for (const key of path.split('.')) {
    if (!key || UNSAFE_PATH_PARTS.has(key) || value === null || typeof value !== 'object')
      return undefined;
    const entry = Object.getOwnPropertyDescriptor(value, key);
    if (!entry || !Object.hasOwn(entry, 'value')) return undefined;
    value = entry.value;
  }
  return value;
}

export function textValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

export function endpoint(base: string | undefined, fallback?: string, suffix?: string): URL {
  const input = base?.trim() || fallback;
  const url = input ? URL.parse(input) : null;
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new SpeechGatewayError('请配置有效的 HTTP 或 HTTPS 语音服务地址');
  if (suffix) {
    const path = url.pathname.replace(/\/+$/, '');
    url.pathname = path.endsWith(suffix) ? path : path + suffix;
  }
  url.hash = '';
  return url;
}

export function httpEndpointOrigin(
  base: string | undefined,
  fallback?: string,
): string | undefined {
  try {
    return endpoint(base, fallback).origin;
  } catch {
    return undefined;
  }
}

export function voiceLanguage(voice: string): string | undefined {
  return /^[a-z]{2,3}-[a-z]{2}(?=-|$)/i.exec(voice)?.[0];
}

/** JSON 音频解码拒绝 Node Buffer 会静默截断的无效编码。 */
export function decodeAudio(value: unknown, encoding: 'base64' | 'hex'): Buffer {
  const text = typeof value === 'string' ? value.replace(/\s/g, '') : '';
  const valid =
    encoding === 'hex'
      ? /^(?:[\da-f]{2})+$/i.test(text)
      : /^(?:[a-z\d+/]{4})*(?:[a-z\d+/]{2}={0,2}|[a-z\d+/]{3}=?)?$/i.test(text);
  if (!text || !valid || (text.includes('=') && text.length % 4 !== 0))
    throw new SpeechGatewayError('语音服务未返回有效的编码音频');
  return Buffer.from(text, encoding);
}

export function wavOrPcm(audio: Buffer, sampleRate: number): Uint8Array {
  return audio.toString('ascii', 0, 4) === 'RIFF' ? audio : pcm16ToWav(audio, sampleRate);
}

export async function responseBytes(response: Response): Promise<Buffer> {
  return Buffer.from(await response.arrayBuffer());
}
