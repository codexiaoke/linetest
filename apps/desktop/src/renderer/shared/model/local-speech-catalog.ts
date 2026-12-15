import type {
  LocalModelCapability,
  PreflightComputeInfo,
  PreflightHardwareTier,
  RecommendedLocalModel,
  WorkbenchSnapshot,
} from '@linetest/contracts';

export type SpeechModel = Pick<
  RecommendedLocalModel,
  | 'id'
  | 'name'
  | 'capability'
  | 'architecture'
  | 'summary'
  | 'estimatedBytes'
  | 'upstreamRepoUrl'
  | 'licenseSpdx'
  | 'supportsCloning'
> & {
  importOnly?: boolean;
  minMemoryGb: number;
  recommendedTiers: readonly PreflightHardwareTier[];
};

const light = {
  minMemoryGb: 8,
  recommendedTiers: ['light', 'full'] as const,
  supportsCloning: false,
  licenseSpdx: 'Apache-2.0',
};
const full = { ...light, minMemoryGb: 16, recommendedTiers: ['full'] as const };

/** 公开推荐信息只用于选型和许可提示。下载源、文件清单与校验均由宿主按 ID 决定。 */
export const LOCAL_SPEECH_CATALOG: readonly SpeechModel[] = [
  {
    ...light,
    id: 'asr-sensevoice-zh-en',
    importOnly: true,
    licenseSpdx: 'LicenseRef-FunASR-Model-1.1',
    capability: 'asr',
    architecture: 'sensevoice',
    name: 'SenseVoiceSmall',
    summary: '快速识别普通话、英语和粤语等，带逐词时间戳',
    estimatedBytes: 163_646_737,
    upstreamRepoUrl: 'https://huggingface.co/FunAudioLLM/SenseVoiceSmall',
  },
  {
    ...light,
    id: 'asr-paraformer-zh',
    capability: 'asr',
    architecture: 'paraformer',
    name: 'Paraformer-zh',
    summary: '高精度中文识别',
    estimatedBytes: 234_695_552,
    upstreamRepoUrl: 'https://huggingface.co/csukuangfj/sherpa-onnx-paraformer-zh-2023-09-14',
  },
  {
    ...light,
    id: 'tts-kokoro-zh-en',
    capability: 'tts',
    architecture: 'kokoro',
    name: 'Kokoro-82M v1.1',
    summary: '中英双语配音，多种音色可选',
    estimatedBytes: 147_052_523,
    upstreamRepoUrl: 'https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh',
  },
  {
    ...light,
    id: 'tts-matcha-zh-en',
    capability: 'tts',
    architecture: 'matcha',
    name: 'Matcha-Icefall',
    summary: '轻量、快速的中英文配音',
    estimatedBytes: 132_916_686,
    upstreamRepoUrl: 'https://modelscope.cn/models/dengcunqin/matcha_tts_zh_en_20251010',
  },
  {
    ...full,
    id: 'tts-zipvoice-clone',
    importOnly: true,
    licenseSpdx: 'LicenseRef-CC-BY-NC',
    capability: 'tts',
    architecture: 'zipvoice',
    name: 'ZipVoice-Distill',
    summary: '仅限非商用。请使用本人或已获授权的参考录音和对应原文。',
    supportsCloning: true,
    estimatedBytes: 169_625_967,
    upstreamRepoUrl: 'https://huggingface.co/k2-fsa/ZipVoice',
  },
  {
    ...full,
    id: 'tts-qwen3-mlx-custom',
    capability: 'tts',
    architecture: 'qwen3_tts_mlx',
    name: 'Qwen3-TTS CustomVoice',
    summary: '预设音色，可调语气。配音需另接本地 MCP 服务。',
    estimatedBytes: 3_080_138_901,
    upstreamRepoUrl: 'https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit',
  },
  {
    ...full,
    id: 'tts-qwen3-mlx-base',
    capability: 'tts',
    architecture: 'qwen3_tts_mlx',
    name: 'Qwen3-TTS Base',
    summary: '克隆本人的声音。配音需另接本地 MCP 服务。',
    supportsCloning: true,
    estimatedBytes: 3_104_156_243,
    upstreamRepoUrl: 'https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit',
  },
];

/** 未做体检时只列出要求；磁盘和内存建议不替用户切换服务。 */
export function modelHardwareHint(model: SpeechModel, compute?: PreflightComputeInfo) {
  const apple = model.architecture === 'qwen3_tts_mlx';
  if (apple && !compute?.isAppleSilicon) return '仅支持 Apple Silicon';
  if (!compute || compute.memoryGb < model.minMemoryGb)
    return '建议 ' + model.minMemoryGb + ' GB+ 内存';
  if (
    !model.recommendedTiers.includes(compute.recommendedTier) ||
    (compute.diskFreeBytes !== undefined && compute.diskFreeBytes < model.estimatedBytes)
  )
    return '空间偏紧，推荐云端';
  return '推荐本机';
}

/** 体积和速率统一按十进制换算，小文件仍保留字节数。 */
export function modelBytes(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let n = bytes;
  let index = 0;
  while (n >= 1000 && index < units.length - 1) {
    n /= 1000;
    index++;
  }
  return Number(n.toFixed(1)) + ' ' + units[index];
}

const providers = [
  {
    name: '阿里百炼',
    ids: ['alibaba', 'alibaba-cn', 'dashscope', 'bailian', 'qwen'],
    hosts: ['dashscope.aliyuncs.com'],
  },
  { name: 'OpenAI', ids: ['openai'], hosts: ['api.openai.com'] },
  {
    name: '豆包',
    ids: ['doubao', 'volcengine'],
    hosts: ['ark.cn-beijing.volces.com'],
    only: 'tts',
  },
  {
    name: 'MiniMax',
    ids: ['minimax', 'minimax-cn'],
    hosts: ['api.minimaxi.com', 'api.minimax.io'],
    only: 'tts',
  },
  { name: 'Groq', ids: ['groq'], hosts: ['api.groq.com'], only: 'asr' },
  { name: '硅基流动', ids: ['siliconflow'], hosts: ['api.siliconflow.cn'], only: 'asr' },
];

/** 自定义端点只认官方 HTTPS 来源，不能凭账号名称、相似域名或协议类型推断凭据归属。 */
export function reusableSpeechKeys(
  accounts: WorkbenchSnapshot['builtinProviders'],
  target: LocalModelCapability,
) {
  return accounts.flatMap((account) => {
    if (!account.enabled || !account.apiKeyConfigured) return [];
    const origin = account.baseUrl && URL.parse(account.baseUrl)?.origin;
    const vendor = providers.find(
      ({ ids, hosts, only }) =>
        (!only || only === target) &&
        (account.baseUrl
          ? hosts.some((host) => origin === 'https://' + host)
          : ids.includes(account.provider)),
    );
    return vendor ? [{ id: account.id, label: vendor.name, account: account.name }] : [];
  });
}
