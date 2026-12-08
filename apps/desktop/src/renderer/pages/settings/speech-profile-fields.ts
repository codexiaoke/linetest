import {
  SpeechDriverKindSchema,
  SpeechProfileSchema,
  type CustomHttpResponseMode,
  type SpeechDriverKind,
  type SpeechProfileSummary,
} from '@linetest/contracts';

const FIELD_LABELS = {
  baseUrl: '接口地址',
  model: '模型',
  appId: '应用 ID',
  resourceId: '资源 ID',
  emotion: '情绪',
  groupId: '群组 ID',
  region: '区域',
  language: '朗读语言',
  sampleRate: '采样率（Hz）',
  responseAudioPath: '音频字段路径',
  apiKey: 'API 密钥',
  accessToken: '访问令牌',
};

export type SpeechProfileField = keyof typeof FIELD_LABELS;

type DriverFields = {
  label: string;
  description: string;
  fields: readonly SpeechProfileField[];
};

export const SPEECH_DRIVERS = {
  openai_compat: {
    label: 'OpenAI 兼容',
    description: '适用于 OpenAI 或兼容其语音 API 的服务。',
    fields: ['baseUrl', 'model', 'apiKey'],
  },
  doubao_tts: {
    label: '豆包语音',
    description: '使用火山引擎应用与语音资源。',
    fields: ['appId', 'accessToken', 'resourceId', 'emotion', 'baseUrl'],
  },
  minimax_tts: {
    label: 'MiniMax T2A',
    description: '适合使用 MiniMax 音色或指定情绪。',
    fields: ['apiKey', 'groupId', 'model', 'emotion', 'baseUrl'],
  },
  dashscope_cosyvoice: {
    label: '阿里百炼 CosyVoice',
    description: '适合使用百炼的 CosyVoice 音色。',
    fields: ['apiKey', 'model', 'baseUrl'],
  },
  azure_speech: {
    label: 'Azure Speech',
    description: '使用 Azure 语音资源及其所在区域。',
    fields: ['region', 'apiKey', 'language', 'baseUrl'],
  },
  elevenlabs_tts: {
    label: 'ElevenLabs',
    description: '适合需要词级对齐的旁白。',
    fields: ['apiKey', 'model', 'baseUrl'],
  },
  fish_audio: {
    label: 'Fish Audio',
    description: '可使用 Fish Audio 的参考音色。',
    fields: ['apiKey', 'model', 'baseUrl'],
  },
  google_tts: {
    label: 'Google Cloud TTS',
    description: '适合按语言选择 Google Cloud 音色。',
    fields: ['apiKey', 'language', 'sampleRate', 'baseUrl'],
  },
  mcp_speech: {
    label: '本地 MCP 克隆语音',
    description: '使用高级参数连接本地 MCP 工具。语速由本地 MCP 服务决定。',
    fields: [],
  },
  system_say: {
    label: 'macOS 系统免费语音',
    description: '使用 macOS 已安装的声线，例如 Tingting。',
    fields: [],
  },
  custom_http: {
    label: '自定义 HTTP 接口',
    description: '适合需要自定义请求和音频响应格式的服务。',
    fields: ['baseUrl', 'model'],
  },
} satisfies Record<SpeechDriverKind, DriverFields>;

export const SPEECH_DRIVER_OPTIONS = SpeechDriverKindSchema.options.map((value) => ({
  value,
  label: SPEECH_DRIVERS[value].label,
}));

export const RESPONSE_MODES = [
  { value: 'binary_wav', label: 'WAV 文件' },
  { value: 'pcm_16le', label: '16 位 PCM' },
  { value: 'json_base64', label: 'JSON 中的 Base64 音频' },
  { value: 'json_hex', label: 'JSON 中的十六进制音频' },
] satisfies readonly { value: CustomHttpResponseMode; label: string }[];

export function profileFields(driver: SpeechDriverKind, responseMode: CustomHttpResponseMode) {
  const fields: readonly SpeechProfileField[] = SPEECH_DRIVERS[driver].fields;
  if (driver !== 'custom_http') return fields;
  if (responseMode === 'pcm_16le') return [...fields, 'sampleRate'] as const;
  if (responseMode !== 'binary_wav') return [...fields, 'responseAudioPath'] as const;
  return fields;
}

export function fieldLabel(field: SpeechProfileField) {
  return FIELD_LABELS[field];
}

export function isSecretField(field: SpeechProfileField) {
  return field === 'apiKey' || field === 'accessToken';
}

function readHeaders(text: string) {
  if (!text) return undefined;
  try {
    const entries = new Headers();
    if (text.startsWith('{')) {
      const raw: unknown = JSON.parse(text);
      const parsed = SpeechProfileSchema.shape.headers.parse(raw);
      for (const [key, value] of Object.entries(parsed ?? {})) entries.set(key, value);
    } else {
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const colon = line.indexOf(':');
        if (colon < 1) throw Error();
        entries.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
      }
    }
    return Object.fromEntries(entries);
  } catch {
    throw Error('请求头请填写为每行一组「名称: 值」，或填写 JSON 对象。');
  }
}

/** 只读取当前驱动可用的字段。快照省略的参数留给宿主处理，空白密钥字段不提交。 */
export function readSpeechProfile(
  form: FormData,
  driver: SpeechDriverKind,
  responseMode: CustomHttpResponseMode,
  enabled: boolean,
  previous: SpeechProfileSummary | undefined,
) {
  const read = (key: string) => String(form.get(key) ?? '').trim() || undefined;
  const custom = driver === 'custom_http';
  const fields = profileFields(driver, responseMode);
  const values = Object.fromEntries(
    fields.flatMap((key) => {
      const value = read(key);
      return value === undefined ? [] : [[key, key === 'sampleRate' ? Number(value) : value]];
    }),
  );
  const speed = driver === 'mcp_speech' ? undefined : read('speed');
  if (speed !== undefined && !(Number(speed) >= 0.5 && Number(speed) <= 2))
    throw Error('语速须为 0.5 至 2.0 倍。');
  const advanced = driver === 'mcp_speech' ? read('extra') : undefined;
  let extra: unknown;
  if (advanced) {
    try {
      const raw: unknown = JSON.parse(advanced);
      extra = SpeechProfileSchema.shape.extra.parse(raw);
    } catch {
      throw Error('MCP 高级参数请填写为有效的 JSON 对象。');
    }
  }
  const headers = custom ? readHeaders(read('headers') ?? '') : undefined;
  const bodyTemplate = custom ? read('bodyTemplate') : undefined;
  const profile = SpeechProfileSchema.safeParse({
    ...values,
    id: previous?.id ?? crypto.randomUUID(),
    driver,
    name: read('name'),
    voice: read('voice'),
    speed: speed === undefined ? undefined : Number(speed),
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
