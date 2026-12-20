import {
  SPEECH_DRIVER_LABELS,
  SPEECH_VOICE_PRESETS,
  type VoicePreset,
  SpeechDriverKindSchema,
  type CustomHttpResponseMode,
  type SpeechDriverKind,
} from '@linetest/contracts';

export const FIELD_LABELS = {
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

export type SpeechProfileField = keyof typeof FIELD_LABELS;

export const FIELD_PLACEHOLDERS: Partial<Record<SpeechProfileField, string>> = {
  baseUrl: '留空使用官方默认地址',
  model: '留空使用推荐模型',
  region: '例如 eastasia',
  language: '例如 zh-CN',
  emotion: '例如 happy / calm',
  sampleRate: '例如 24000',
  responseAudioPath: '例如 data.audio',
};

export type { VoicePreset } from '@linetest/contracts';

type DriverMeta = {
  readonly label: string;
  readonly tag?: string;
  readonly group: 'recommended' | 'developer';
  readonly defaultName: string;
  readonly defaultVoice?: string;
  readonly voicePlaceholder?: string;
  readonly voicePresets?: readonly VoicePreset[] | undefined;
  readonly primaryFields: readonly SpeechProfileField[];
  readonly optionalFields: readonly SpeechProfileField[];
};

export const SPEECH_DRIVERS = {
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
    voicePresets: SPEECH_VOICE_PRESETS.dashscope_cosyvoice,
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
    voicePresets: SPEECH_VOICE_PRESETS.minimax_tts,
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
    voicePresets: SPEECH_VOICE_PRESETS.openai_compat,
    primaryFields: ['apiKey'],
    optionalFields: ['baseUrl', 'model'],
  },
  azure_speech: {
    label: SPEECH_DRIVER_LABELS.azure_speech,
    group: 'recommended',
    defaultName: 'Azure 配音',
    defaultVoice: 'zh-CN-XiaoxiaoNeural',
    voicePlaceholder: '例如 zh-CN-XiaoxiaoNeural',
    voicePresets: SPEECH_VOICE_PRESETS.azure_speech,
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
    voicePresets: SPEECH_VOICE_PRESETS.google_tts,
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
  local_model: {
    label: SPEECH_DRIVER_LABELS.local_model,
    tag: '离线免费 · 隐私本机',
    group: 'recommended',
    defaultName: SPEECH_DRIVER_LABELS.local_model,
    voicePlaceholder: '选择预设或填写自定义音色',
    primaryFields: [],
    optionalFields: [],
  },
} satisfies Record<SpeechDriverKind, DriverMeta>;

export const RECOMMENDED_DRIVERS: readonly SpeechDriverKind[] = [
  'local_model',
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
