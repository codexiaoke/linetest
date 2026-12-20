import {
  SPEECH_VOICE_PRESETS,
  SpeechProfileSummarySchema,
  type PronunciationRule,
  type SpeechProfile,
  type SpeechProfileSummary,
} from '@linetest/contracts';
import { parseArgsString } from './mcp-speech-client.js';
import { getSpeechProvider } from './providers/index.js';
import { endpoint } from './providers/types.js';

const REDACT_MARKER = '[已隐藏]';
const SECRET_KEY_PATTERN = /api[-_]?key|token|secret/i;
const SECRET_ARG_PATTERN = /^(?:--(?:api[-_]?key|token|secret)|-k)(?:=(.*))?$/is;

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extraSecretsFromValue(value: unknown, sensitive = false): string[] {
  if (typeof value === 'string') return sensitive && value.trim() ? [value.trim()] : [];
  if (Array.isArray(value)) {
    return value.flatMap((item) => extraSecretsFromValue(item, sensitive));
  }
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, child]) =>
      extraSecretsFromValue(child, sensitive || SECRET_KEY_PATTERN.test(key)),
    );
  }
  return [];
}

function extraArgSecrets(rawArgs: unknown): string[] {
  const argv =
    Array.isArray(rawArgs) && rawArgs.every((arg): arg is string => typeof arg === 'string')
      ? rawArgs
      : typeof rawArgs === 'string'
        ? parseArgsString(rawArgs)
        : [];
  const found: string[] = [];
  for (const [index, arg] of argv.entries()) {
    const match = SECRET_ARG_PATTERN.exec(arg);
    if (!match) continue;
    const secret = match[1] ?? argv[index + 1];
    if (secret?.trim()) found.push(secret.trim());
  }
  return found;
}

/** 检测语音配置档 `extra`（含本地 MCP 启动参数与敏感键）中是否包含凭据。 */
export function hasSpeechExtraSecrets(profile?: SpeechProfile): boolean {
  if (!profile?.extra) return false;
  return (
    extraSecretsFromValue(profile.extra).length > 0 ||
    extraArgSecrets(profile.extra.args).length > 0
  );
}

function secretsOf(profile?: SpeechProfile): string[] {
  if (!profile) return [];
  const values = [
    profile.apiKey,
    profile.accessToken,
    ...Object.values(profile.headers ?? {}),
    ...extraSecretsFromValue(profile.extra),
    ...extraArgSecrets(profile.extra?.args),
  ];
  return values.flatMap((value) => {
    const secret = value?.trim();
    if (!secret) return [];
    const credential = /^(?:Bearer|Basic)[\s;]+(.+)$/i.exec(secret)?.[1];
    return credential ? [secret, credential] : [secret];
  });
}

function secretPattern(profiles: readonly SpeechProfile[]) {
  const variants = new Set(
    profiles
      .flatMap(secretsOf)
      .flatMap((value) => [
        value,
        JSON.stringify(value).slice(1, -1),
        new URLSearchParams({ value }).toString().slice('value='.length),
        encodeURIComponent(Buffer.from(value).toString('utf8')),
      ]),
  );
  if (variants.size === 0) return /(?!)/gu;
  const pattern = [...variants]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegex)
    .join('|');
  return new RegExp(pattern, 'gu');
}

/** 屏蔽配置中的密钥、令牌和自定义头值，包括常见的 JSON、URL 转义形式。 */
export function redactSecretText(message: string, profile?: SpeechProfile): string {
  return message.replace(secretPattern(profile ? [profile] : []), () => REDACT_MARKER);
}

/** 使用各驱动的真实默认端点计算 HTTP 请求来源，本机驱动没有网络来源。 */
export function speechProfileEndpointOrigin(profile: SpeechProfile): string | undefined {
  return getSpeechProvider(profile.driver).endpointOrigin(profile);
}

/** 供设置页回填和保存匹配使用，只公开 HTTP 来源。 */
export function summarizeBaseUrl(baseUrl: string | undefined): string | undefined {
  const url = baseUrl ? URL.parse(baseUrl) : null;
  return url && ['https:', 'http:'].includes(url.protocol) ? url.origin : undefined;
}

/** 校验自定义地址合法性及对应驱动的必需凭据/参数是否齐全。 */
export function isSpeechProfileConfigured(profile: SpeechProfile): boolean {
  if (profile.baseUrl?.trim()) {
    try {
      endpoint(profile.baseUrl);
    } catch {
      return false;
    }
  }
  return getSpeechProvider(profile.driver).isConfigured(profile);
}

/** 严格白名单构造工作台摘要；URL 只公开端点，凭据、查询参数和片段留在主进程。 */
export function summarizeSpeechProfile(profile: SpeechProfile): SpeechProfileSummary {
  const clean = (value: string | undefined) =>
    value === undefined ? undefined : redactSecretText(value, profile);
  const provider = getSpeechProvider(profile.driver);
  return SpeechProfileSummarySchema.parse({
    id: clean(profile.id),
    name: clean(profile.name)?.slice(0, 80),
    driver: profile.driver,
    enabled: profile.enabled,
    voice: clean(profile.voice),
    model: clean(profile.model),
    localModelId: clean(profile.localModelId),
    speed: profile.speed,
    baseUrl: summarizeBaseUrl(profile.baseUrl),
    site: profile.site,
    region: clean(profile.region),
    appId: clean(profile.appId),
    resourceId: clean(profile.resourceId),
    groupId: clean(profile.groupId),
    emotion: clean(profile.emotion),
    language: clean(profile.language),
    responseMode: profile.responseMode,
    responseAudioPath: clean(profile.responseAudioPath),
    sampleRate: profile.sampleRate,
    configured: isSpeechProfileConfigured(profile),
    hasSecret: secretsOf(profile).length > 0,
    supportsTimestamps: Boolean(provider.supportsTimestamps),
  });
}

/** 标识含有任一本机语音凭据时，该配置档不参与 ACP 枚举。 */
export function canExposeSpeechProfileToAcp(
  profile: SpeechProfile,
  allProfiles: readonly SpeechProfile[],
) {
  return !secretPattern([...allProfiles, profile]).test(profile.id);
}

/** ACP 只需选择配置档和音色，端点、请求结构及全部配置档的凭据均留在宿主。 */
export function summarizeSpeechProfileForAcp(
  profile: SpeechProfile,
  allProfiles: readonly SpeechProfile[],
): SpeechProfileSummary {
  const pattern = secretPattern([...allProfiles, profile]);
  const credential = new RegExp(pattern.source, 'u');
  if (credential.test(profile.id)) throw new Error('语音配置档标识含有本机凭据');
  const mask = [REDACT_MARKER, '•••', '——'].find((label) => !credential.test(label));
  if (!mask) throw new Error('无法生成安全的语音配置档摘要');
  const clean = (value: string | undefined, limit?: number) => {
    if (value === undefined) return;
    const cleaned = value.replace(pattern, () => mask).slice(0, limit);
    return credential.test(cleaned) ? mask : cleaned;
  };
  const provider = getSpeechProvider(profile.driver);
  const voice = clean(profile.voice);
  const voiceLabel = SPEECH_VOICE_PRESETS[profile.driver]?.find(({ id }) => id === voice)?.label;
  return SpeechProfileSummarySchema.parse({
    id: profile.id,
    name: clean(profile.name, 80),
    driver: profile.driver,
    enabled: profile.enabled,
    voice,
    ...(voiceLabel && !credential.test(voiceLabel) && { voiceLabel }),
    model: clean(profile.model),
    speed: profile.speed,
    emotion: clean(profile.emotion),
    language: clean(profile.language),
    configured: isSpeechProfileConfigured(profile),
    hasSecret: secretsOf(profile).length > 0,
    supportsTimestamps: Boolean(provider.supportsTimestamps),
  });
}

type Substitution = {
  start: number;
  end: number;
  readingStart: number;
  readingEnd: number;
};

/** 在原文上找替换位置；同起点优先用较长词条，替换结果不会再次进入词典。 */
export function applyPronunciation(text: string, rules: readonly PronunciationRule[] = []) {
  const matches = rules
    .filter((rule) => rule.term.length > 0)
    .flatMap(({ term, reading, caseSensitive }) =>
      [...text.matchAll(new RegExp(escapeRegex(term), caseSensitive ? 'gu' : 'giu'))].map(
        ({ index, 0: match }) => ({ start: index, end: index + match.length, reading }),
      ),
    )
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const substitutions: Substitution[] = [];
  let cursor = 0;
  let readingText = '';
  for (const { start, end, reading } of matches) {
    if (start < cursor) continue;
    readingText += text.slice(cursor, start);
    const readingStart = readingText.length;
    readingText += reading;
    substitutions.push({ start, end, readingStart, readingEnd: readingText.length });
    cursor = end;
  }
  return { readingText: readingText + text.slice(cursor), substitutions };
}

/** 朗读使用独立文本，字幕原文中的高亮标记和术语拼写由调用方原样保留。 */
export function prepareReadingText(displayText: string, rules?: readonly PronunciationRule[]) {
  return applyPronunciation(displayText.replace(/\*\*([^*\n]+)\*\*/gu, '$1'), rules).readingText;
}
