import {
  SpeechProfileSchema,
  type CustomHttpResponseMode,
  type SpeechDriverKind,
  type SpeechProfileSummary,
} from '@linetest/contracts';
import {
  DEVELOPER_DRIVERS,
  FIELD_LABELS,
  FIELD_PLACEHOLDERS,
  RECOMMENDED_DRIVERS,
  RESPONSE_MODES,
  SPEECH_DRIVERS,
  SPEECH_DRIVER_OPTIONS,
  type SpeechProfileField,
  type VoicePreset,
} from './speech/speech-driver-catalog';

export {
  DEVELOPER_DRIVERS,
  RECOMMENDED_DRIVERS,
  RESPONSE_MODES,
  SPEECH_DRIVERS,
  SPEECH_DRIVER_OPTIONS,
  type SpeechProfileField,
  type VoicePreset,
};

export function primaryProfileFields(
  driver: SpeechDriverKind,
  responseMode: CustomHttpResponseMode,
): readonly SpeechProfileField[] {
  const fields: readonly SpeechProfileField[] = SPEECH_DRIVERS[driver].primaryFields;
  if (driver !== 'custom_http') return fields;
  if (responseMode === 'pcm_16le') return [...fields, 'sampleRate'] as const;
  if (responseMode !== 'binary_wav') return [...fields, 'responseAudioPath'] as const;
  return fields;
}

export function optionalProfileFields(driver: SpeechDriverKind): readonly SpeechProfileField[] {
  return SPEECH_DRIVERS[driver].optionalFields;
}

export function profileFields(
  driver: SpeechDriverKind,
  responseMode: CustomHttpResponseMode,
): readonly SpeechProfileField[] {
  return [...primaryProfileFields(driver, responseMode), ...optionalProfileFields(driver)];
}

export function fieldLabel(field: SpeechProfileField) {
  return FIELD_LABELS[field];
}

export function fieldPlaceholder(field: SpeechProfileField) {
  return FIELD_PLACEHOLDERS[field];
}

export function isSecretField(field: SpeechProfileField) {
  return field === 'apiKey' || field === 'accessToken';
}

function parseJsonHeaders(text: string, entries: Headers) {
  const raw: unknown = JSON.parse(text);
  const parsed = SpeechProfileSchema.shape.headers.parse(raw);
  for (const [key, value] of Object.entries(parsed ?? {})) {
    entries.set(key, value);
  }
}

function parseLineHeaders(text: string, entries: Headers) {
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const colon = line.indexOf(':');
    if (colon < 1) throw Error();
    entries.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
}

function readHeaders(text: string) {
  if (!text) return undefined;
  try {
    const entries = new Headers();
    if (text.startsWith('{')) parseJsonHeaders(text, entries);
    else parseLineHeaders(text, entries);
    return Object.fromEntries(entries);
  } catch {
    throw Error('请求头请填写为每行一组「名称: 值」，或填写 JSON 对象。');
  }
}

function readMcpExtra(read: (key: string) => string | undefined) {
  const merged: Record<string, unknown> = {};
  const advanced = read('extra');
  if (advanced) {
    try {
      const raw: unknown = JSON.parse(advanced);
      Object.assign(merged, SpeechProfileSchema.shape.extra.parse(raw) ?? {});
    } catch {
      throw Error('MCP 参数请填写有效的 JSON 对象。');
    }
  }
  const stringMappings: readonly [string, string][] = [
    ['mcpCommand', 'command'],
    ['mcpArgs', 'args'],
    ['mcpToolName', 'toolName'],
    ['mcpProcessing', 'processing'],
  ];
  for (const [formKey, targetKey] of stringMappings) {
    const value = read(formKey);
    if (value !== undefined) merged[targetKey] = value;
  }
  const seedRaw = read('mcpSeed');
  if (seedRaw !== undefined) {
    const seed = Number(seedRaw);
    if (!Number.isSafeInteger(seed)) throw Error('随机种子须为整数。');
    merged.seed = seed;
  }
  return Object.keys(merged).length > 0 ? SpeechProfileSchema.shape.extra.parse(merged) : undefined;
}

// 旧档未标站点时沿用海外，表单显示与提交保持一致。
export function miniMaxSite(profile?: SpeechProfileSummary) {
  return profile?.site ?? (profile ? 'global' : 'cn');
}

function parseSpeedField(
  driver: SpeechDriverKind,
  read: (key: string) => string | undefined,
): number | undefined {
  if (driver === 'mcp_speech') return undefined;
  const raw = read('speed');
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!(parsed >= 0.5 && parsed <= 2)) throw Error('语速须为 0.5 至 2.0 倍。');
  return parsed;
}

function readDriverValues(
  fields: readonly SpeechProfileField[],
  read: (key: string) => string | undefined,
) {
  return Object.fromEntries(
    fields.flatMap((key) => {
      const value = read(key);
      return value === undefined ? [] : [[key, key === 'sampleRate' ? Number(value) : value]];
    }),
  );
}

function localModelField(driver: SpeechDriverKind, read: (key: string) => string | undefined) {
  if (driver !== 'local_model') return {};
  const localModelId = read('localModelId');
  if (!localModelId) throw Error('请先选择本地配音模型。');
  const refAudioPath = read('refAudioPath');
  const refText = read('refText');
  if (Boolean(refAudioPath) !== Boolean(refText)) throw Error('请同时填写参考录音路径和原文。');
  return { localModelId, ...(refAudioPath && refText && { extra: { refAudioPath, refText } }) };
}

export interface ReadSpeechProfileInput {
  form: FormData;
  driver: SpeechDriverKind;
  responseMode: CustomHttpResponseMode;
  enabled: boolean;
  previous: SpeechProfileSummary | undefined;
}

/** 只读取当前驱动可用的字段。快照省略的参数留给宿主处理，空白密钥字段不提交。 */
export function readSpeechProfile(input: ReadSpeechProfileInput) {
  const { form, driver, responseMode, enabled, previous } = input;
  const read = (key: string) => String(form.get(key) ?? '').trim() || undefined;
  const custom = driver === 'custom_http';
  const values = readDriverValues(profileFields(driver, responseMode), read);
  const speed = parseSpeedField(driver, read);
  const extra = driver === 'mcp_speech' ? readMcpExtra(read) : undefined;
  const headers = custom ? readHeaders(read('headers') ?? '') : undefined;
  const bodyTemplate = custom ? read('bodyTemplate') : undefined;
  const profile = SpeechProfileSchema.safeParse({
    ...values,
    ...localModelField(driver, read),
    ...(driver === 'minimax_tts' && { site: read('site') ?? miniMaxSite(previous) }),
    id: previous?.id ?? crypto.randomUUID(),
    driver,
    name: read('name'),
    voice: read('voice'),
    speed,
    enabled,
    ...(custom ? { responseMode } : {}),
    ...(headers === undefined ? {} : { headers }),
    ...(bodyTemplate === undefined ? {} : { bodyTemplate }),
    ...(extra === undefined ? {} : { extra }),
  });
  if (!profile.success) throw Error('请输入配置名称，并确认采样率为 8000 至 96000 的整数。');
  return {
    profile: profile.data,
    preserveSecret: Boolean(previous),
  };
}
