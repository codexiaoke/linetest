import {
  SPEECH_DRIVER_LABELS,
  SpeechDriverKindSchema,
  SpeechProfileSchema,
  type CustomHttpResponseMode,
  type SpeechDriverKind,
  type SpeechProfileSummary,
} from '@linetest/contracts';

const FIELD_LABELS = {
  baseUrl: '接口地址',
  model: '模型',
  appId: '应用 ID (App ID)',
  resourceId: '资源 ID',
  emotion: '情绪风格',
  groupId: '群组 ID (Group ID)',
  region: '服务区域',
  language: '朗读语言',
  sampleRate: '采样率 (Hz)',
  responseAudioPath: '音频字段路径',
  apiKey: 'API Key',
  accessToken: '访问令牌 (Token)',
};

const FIELD_PLACEHOLDERS: Partial<Record<SpeechProfileField, string>> = {
  baseUrl: '留空使用官方默认地址',
  model: '留空使用推荐模型',
  region: '例如 eastasia',
  language: '例如 zh-CN',
  emotion: '例如 happy / calm',
  sampleRate: '例如 24000',
  responseAudioPath: '例如 data.audio',
};

export type SpeechProfileField = keyof typeof FIELD_LABELS;

export interface VoicePreset {
  readonly id: string;
  readonly label: string;
}

type DriverMeta = {
  readonly label: string;
  readonly tag?: string;
  readonly group: 'recommended' | 'developer';
  readonly defaultName: string;
  readonly defaultVoice?: string;
  readonly voicePlaceholder?: string;
  readonly voicePresets?: readonly VoicePreset[];
  readonly primaryFields: readonly SpeechProfileField[];
  readonly optionalFields: readonly SpeechProfileField[];
};

export const SPEECH_DRIVERS = {
  system_say: {
    label: SPEECH_DRIVER_LABELS.system_say,
    tag: '免费 · 免配置',
    group: 'recommended',
    defaultName: '系统免费朗读',
    defaultVoice: 'Tingting',
    voicePlaceholder: '例如 Tingting',
    voicePresets: [
      { id: 'Tingting', label: 'Tingting（普通话女声）' },
      { id: 'Meijia', label: 'Meijia（台湾女声）' },
      { id: 'Sinji', label: 'Sinji（粤语）' },
      { id: 'Samantha', label: 'Samantha（英文）' },
    ],
    primaryFields: [],
    optionalFields: [],
  },
  doubao_tts: {
    label: SPEECH_DRIVER_LABELS.doubao_tts,
    tag: '中文自然',
    group: 'recommended',
    defaultName: '豆包语音',
    voicePlaceholder: '填写火山引擎音色 ID',
    primaryFields: ['appId', 'accessToken'],
    optionalFields: ['resourceId', 'emotion', 'baseUrl'],
  },
  dashscope_cosyvoice: {
    label: SPEECH_DRIVER_LABELS.dashscope_cosyvoice,
    tag: '高性价比',
    group: 'recommended',
    defaultName: '阿里百炼配音',
    defaultVoice: 'longxiaochun',
    voicePlaceholder: '例如 longxiaochun',
    voicePresets: [
      { id: 'longxiaochun', label: '龙小淳（知性女声）' },
      { id: 'longwan', label: '龙婉（温柔女声）' },
      { id: 'longcheng', label: '龙橙（阳光男声）' },
      { id: 'longshu', label: '龙书（沉稳讲解）' },
    ],
    primaryFields: ['apiKey'],
    optionalFields: ['model', 'baseUrl'],
  },
  minimax_tts: {
    label: SPEECH_DRIVER_LABELS.minimax_tts,
    tag: '情感丰富',
    group: 'recommended',
    defaultName: 'MiniMax 配音',
    defaultVoice: 'Chinese_casual_instructor_nv1',
    voicePlaceholder: '例如 Chinese_casual_instructor_nv1 或自克隆音色 ID',
    voicePresets: [
      { id: 'Chinese_casual_instructor_nv1', label: '轻松讲解（男 · 推荐）' },
      { id: 'male-qn-daxuesheng-jingpin', label: '青年大学生 · 精品（自然聊天）' },
      { id: 'male-qn-jingying-jingpin', label: '精英青年 · 精品（干练科技）' },
      { id: 'Chinese (Mandarin)_Sincere_Adult', label: '真诚青年（男 · 带温度）' },
      { id: 'Chinese (Mandarin)_Unrestrained_Young_Man', label: '不羁青年（男 · 强反转感）' },
      { id: 'Chinese (Mandarin)_Radio_Host', label: '电台男主播（纪录片叙事）' },
      { id: 'Chinese (Mandarin)_Gentleman', label: '温润男声（磁性耐听）' },
      { id: 'Chinese (Mandarin)_Reliable_Executive', label: '沉稳高管（商业深度）' },
      { id: 'Chinese (Mandarin)_Warm_Bestie', label: '温暖闺蜜（女 · 亲切口语）' },
      { id: 'Chinese (Mandarin)_Wise_Women', label: '阅历姐姐（女 · 知性解说）' },
      { id: 'female-yujie-jingpin', label: '御姐 · 精品（女 · 利落气场）' },
      { id: 'Chinese (Mandarin)_Crisp_Girl', label: '清脆少女（女 · 明快轻科普）' },
    ],
    primaryFields: ['apiKey', 'groupId'],
    optionalFields: ['model', 'emotion', 'baseUrl'],
  },
  elevenlabs_tts: {
    label: SPEECH_DRIVER_LABELS.elevenlabs_tts,
    tag: '精准对口型',
    group: 'recommended',
    defaultName: 'ElevenLabs 配音',
    voicePlaceholder: '填写 Voice ID',
    primaryFields: ['apiKey'],
    optionalFields: ['model', 'baseUrl'],
  },
  openai_compat: {
    label: SPEECH_DRIVER_LABELS.openai_compat,
    tag: '通用接口',
    group: 'recommended',
    defaultName: 'OpenAI 配音',
    defaultVoice: 'alloy',
    voicePlaceholder: '例如 alloy',
    voicePresets: [
      { id: 'alloy', label: 'Alloy' },
      { id: 'nova', label: 'Nova' },
      { id: 'shimmer', label: 'Shimmer' },
      { id: 'echo', label: 'Echo' },
      { id: 'onyx', label: 'Onyx' },
    ],
    primaryFields: ['apiKey'],
    optionalFields: ['baseUrl', 'model'],
  },
  azure_speech: {
    label: SPEECH_DRIVER_LABELS.azure_speech,
    group: 'recommended',
    defaultName: 'Azure 配音',
    defaultVoice: 'zh-CN-XiaoxiaoNeural',
    voicePlaceholder: '例如 zh-CN-XiaoxiaoNeural',
    voicePresets: [
      { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓（女）' },
      { id: 'zh-CN-YunxiNeural', label: '云希（男）' },
      { id: 'zh-CN-XiaoyiNeural', label: '晓伊（亲切）' },
    ],
    primaryFields: ['apiKey', 'region'],
    optionalFields: ['language', 'baseUrl'],
  },
  fish_audio: {
    label: SPEECH_DRIVER_LABELS.fish_audio,
    group: 'recommended',
    defaultName: 'Fish Audio 配音',
    voicePlaceholder: '填写参考音色 ID',
    primaryFields: ['apiKey'],
    optionalFields: ['model', 'baseUrl'],
  },
  google_tts: {
    label: SPEECH_DRIVER_LABELS.google_tts,
    group: 'recommended',
    defaultName: 'Google 配音',
    defaultVoice: 'cmn-CN-Wavenet-A',
    voicePlaceholder: '例如 cmn-CN-Wavenet-A',
    voicePresets: [
      { id: 'cmn-CN-Wavenet-A', label: '普通话女声 A' },
      { id: 'cmn-CN-Wavenet-B', label: '普通话男声 B' },
      { id: 'en-US-Neural2-F', label: '美式英文 F' },
    ],
    primaryFields: ['apiKey'],
    optionalFields: ['language', 'sampleRate', 'baseUrl'],
  },
  custom_http: {
    label: SPEECH_DRIVER_LABELS.custom_http,
    group: 'developer',
    defaultName: '自定义语音接口',
    voicePlaceholder: '可选',
    primaryFields: ['baseUrl'],
    optionalFields: ['model'],
  },
  mcp_speech: {
    label: SPEECH_DRIVER_LABELS.mcp_speech,
    group: 'developer',
    defaultName: '本地克隆语音',
    voicePlaceholder: '可选',
    primaryFields: [],
    optionalFields: ['language'],
  },
} satisfies Record<SpeechDriverKind, DriverMeta>;

export const RECOMMENDED_DRIVERS: readonly SpeechDriverKind[] = [
  'system_say',
  'doubao_tts',
  'dashscope_cosyvoice',
  'minimax_tts',
  'elevenlabs_tts',
  'openai_compat',
  'azure_speech',
  'fish_audio',
  'google_tts',
];

export const DEVELOPER_DRIVERS: readonly SpeechDriverKind[] = ['custom_http', 'mcp_speech'];

export const SPEECH_DRIVER_OPTIONS = SpeechDriverKindSchema.options.map((value) => ({
  value,
  label: SPEECH_DRIVERS[value].label,
}));

export const RESPONSE_MODES = [
  { value: 'binary_wav', label: 'WAV 音频流' },
  { value: 'pcm_16le', label: '16 位 PCM 裸流' },
  { value: 'json_base64', label: 'JSON Base64 音频' },
  { value: 'json_hex', label: 'JSON 十六进制音频' },
] satisfies readonly { value: CustomHttpResponseMode; label: string }[];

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
  const command = read('mcpCommand');
  if (command !== undefined) merged.command = command;
  const args = read('mcpArgs');
  if (args !== undefined) merged.args = args;
  const toolName = read('mcpToolName');
  if (toolName !== undefined) merged.toolName = toolName;
  const processing = read('mcpProcessing');
  if (processing !== undefined) merged.processing = processing;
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
  const extra = driver === 'mcp_speech' ? readMcpExtra(read) : undefined;
  const headers = custom ? readHeaders(read('headers') ?? '') : undefined;
  const bodyTemplate = custom ? read('bodyTemplate') : undefined;
  const profile = SpeechProfileSchema.safeParse({
    ...values,
    ...(driver === 'minimax_tts' && {
      site: read('site') ?? miniMaxSite(previous),
    }),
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
