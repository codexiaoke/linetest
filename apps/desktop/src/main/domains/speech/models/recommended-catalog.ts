import {
  RecommendedLocalModelSchema,
  type LocalModelSourceFile,
  type RecommendedLocalModel,
} from '@linetest/contracts';

const releases = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/';
const hf = 'https://huggingface.co/';
const apache = 'https://www.apache.org/licenses/LICENSE-2.0';

/** Kokoro v1.1 的 sid 来自上游 103 人音色表，中文音色编号有空缺，不可按后缀推算。 */
export const kokoroSpeakerIds = new Map([
  ['af_maple', 0],
  ['af_sol', 1],
  ['bf_vale', 2],
  ['zf_001', 3],
  ['zf_017', 11],
  ['zm_009', 58],
  ['zm_100', 102],
]);

function asset(
  tag: string,
  relativePath: string,
  sizeBytes: number,
  sha256?: string,
): LocalModelSourceFile {
  return {
    relativePath,
    sizeBytes,
    ...(sha256 && { sha256 }),
    archiveFormat: relativePath.endsWith('.tar.bz2') ? 'tar.bz2' : 'none',
    mirrors: [releases + tag + '/' + relativePath],
  };
}

const vad = asset(
  'asr-models',
  'silero_vad.onnx',
  643854,
  '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6',
);

type Entry = Pick<
  RecommendedLocalModel,
  | 'id'
  | 'name'
  | 'capability'
  | 'architecture'
  | 'summary'
  | 'upstreamRepoUrl'
  | 'licenseSpdx'
  | 'licenseUrl'
  | 'files'
> &
  Partial<Pick<RecommendedLocalModel, 'speakers' | 'supportsCloning'>>;

function entry(input: Entry) {
  const mlx = input.architecture === 'qwen3_tts_mlx';
  const full = mlx || input.architecture === 'zipvoice';
  const estimatedBytes = input.files.reduce((total, file) => total + (file.sizeBytes ?? 0), 0);
  return RecommendedLocalModelSchema.parse({
    ...input,
    estimatedBytes,
    recommendedTiers: full ? ['full'] : ['light', 'full'],
    hardware: {
      minMemoryGb: full ? 16 : 8,
      appleSiliconOnly: mlx,
      minDiskBytes: estimatedBytes * (mlx ? 2 : 5),
    },
  });
}

function qwen(custom: boolean) {
  const variant = custom ? 'CustomVoice' : 'Base';
  const url = hf + 'mlx-community/Qwen3-TTS-12Hz-1.7B-' + variant + '-8bit';
  // 配置、权重与语音分词器必须来自同一个不可变版本。
  const revision = custom
    ? '41d3337e8b7f2843a75841595fc14e4b9a7a4b96'
    : 'e7dd0585652209fa0d7783659aad4e8a324de11c';
  const files: [string, number, string?][] = [
    ['config.json', custom ? 6058 : 5522],
    ['generation_config.json', 245],
    ['merges.txt', 1671839],
    ['model.safetensors.index.json', custom ? 71786 : 78070],
    ['preprocessor_config.json', 127],
    ['tokenizer_config.json', 7344],
    ['vocab.json', 2776833],
    ['speech_tokenizer/config.json', 2336],
    ['speech_tokenizer/configuration.json', 76],
    ['speech_tokenizer/preprocessor_config.json', 234],
    [
      'speech_tokenizer/model.safetensors',
      682293092,
      '836b7b357f5ea43e889936a3709af68dfe3751881acefe4ecf0dbd30ba571258',
    ],
    [
      'model.safetensors',
      custom ? 2393308931 : 2417320525,
      custom
        ? 'b696f4bf45f54497b6de758981e76f1410bd68af05a657477dee466b0202df1a'
        : 'b965c581ccf6aa852a4124feeb7a8a111542ee7b213139368b4cc7ba7fd4728b',
    ],
  ];
  return entry({
    id: custom ? 'tts-qwen3-mlx-custom' : 'tts-qwen3-mlx-base',
    name: 'Qwen3-TTS MLX ' + variant,
    capability: 'tts',
    architecture: 'qwen3_tts_mlx',
    summary: custom ? '适用于 Apple 芯片的预设音色配音' : '适用于 Apple 芯片的参考音频克隆',
    supportsCloning: !custom,
    upstreamRepoUrl: url,
    licenseSpdx: 'Apache-2.0',
    licenseUrl: apache,
    speakers: custom
      ? ['dylan', 'aiden', 'uncle_fu', 'vivian', 'serena'].map((id) => ({ id, label: id }))
      : [],
    files: files.map(([relativePath, sizeBytes, sha256]) => ({
      relativePath,
      sizeBytes,
      sha256,
      archiveFormat: 'none',
      mirrors: [url + '/resolve/' + revision + '/' + relativePath],
    })),
  });
}

/** 七个稳定标识供导入识别。权重许可与代码许可分开核实，不能把非商用模型标成 Apache。 */
export const LOCAL_MODEL_CATALOG: readonly RecommendedLocalModel[] = [
  entry({
    id: 'asr-sensevoice-zh-en',
    name: 'SenseVoice',
    capability: 'asr',
    architecture: 'sensevoice',
    summary: '中英日韩及粤语识别，适用 FunASR 模型许可',
    upstreamRepoUrl: hf + 'FunAudioLLM/SenseVoiceSmall',
    licenseSpdx: 'LicenseRef-FunASR-Model-1.1',
    licenseUrl: 'https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE',
    files: [
      asset(
        'asr-models',
        'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2',
        163002883,
        '7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e',
      ),
      vad,
    ],
  }),
  entry({
    id: 'asr-paraformer-zh',
    name: 'Paraformer 中文',
    capability: 'asr',
    architecture: 'paraformer',
    summary: '中文语音识别，包含静音检测',
    upstreamRepoUrl: hf + 'csukuangfj/sherpa-onnx-paraformer-zh-2023-09-14',
    licenseSpdx: 'Apache-2.0',
    licenseUrl: apache,
    files: [
      asset(
        'asr-models',
        'sherpa-onnx-paraformer-zh-2023-09-14.tar.bz2',
        234051698,
        '9c49fd9c6fb63de8e18c1054cf3d100f804741b7e608e187923cd8ff09fa9f03',
      ),
      vad,
    ],
  }),
  entry({
    id: 'tts-kokoro-zh-en',
    name: 'Kokoro v1.1',
    capability: 'tts',
    architecture: 'kokoro',
    summary: '中英文多音色配音',
    upstreamRepoUrl: hf + 'hexgrad/Kokoro-82M-v1.1-zh',
    licenseSpdx: 'Apache-2.0',
    licenseUrl: apache,
    speakers: [...kokoroSpeakerIds.keys()].map((id) => ({
      id,
      label: id,
      language: id.startsWith('z') ? 'zh' : 'en',
      gender: id.startsWith('zm') ? 'male' : 'female',
    })),
    files: [
      asset(
        'tts-models',
        'kokoro-int8-multi-lang-v1_1.tar.bz2',
        147052523,
        '259c9c8bc906d6078e4e0570421885dabb68b539c2f970fcbb890a58eeaf3e9c',
      ),
    ],
  }),
  entry({
    id: 'tts-matcha-zh-en',
    name: 'Matcha',
    capability: 'tts',
    architecture: 'matcha',
    summary: '中英文单音色配音',
    upstreamRepoUrl: 'https://modelscope.cn/models/dengcunqin/matcha_tts_zh_en_20251010',
    licenseSpdx: 'Apache-2.0',
    licenseUrl: apache,
    speakers: [{ id: '0', label: '默认音色' }],
    files: [
      asset(
        'tts-models',
        'matcha-icefall-zh-en.tar.bz2',
        79033838,
        '271b804af570400d3bcdcb53bf6e53cc9f75180ee763b9f13eb5eaf2b0d086ef',
      ),
      asset(
        'vocoder-models',
        'vocos-16khz-univ.onnx',
        53882848,
        'b599142a1fb8ff03de3e84ac35ff537c619e56f4267a6fe894851a42844acf9e',
      ),
    ],
  }),
  entry({
    id: 'tts-zipvoice-clone',
    name: 'ZipVoice Distill',
    capability: 'tts',
    architecture: 'zipvoice',
    summary: '参考音频与原文克隆，Emilia 权重限非商用',
    supportsCloning: true,
    upstreamRepoUrl: hf + 'k2-fsa/ZipVoice',
    licenseSpdx: 'LicenseRef-CC-BY-NC',
    licenseUrl: hf + 'k2-fsa/ZipVoice#4-license',
    files: [
      asset(
        'tts-models',
        'sherpa-onnx-zipvoice-distill-int8-zh-en-emilia.tar.bz2',
        109162785,
        '77219c8b40f4ee8d73a7f902305ff6c1128ef9b54461c41b4ca6ed890b6c2803',
      ),
      asset(
        'vocoder-models',
        'vocos_24khz.onnx',
        54157409,
        'bcb3b970e384161c4d634f0bb9e999ff1c471b34c9bc0b1049a5014065ed3cc0',
      ),
      asset(
        'tts-models',
        'lexicon-en-us.txt',
        6305773,
        '8b67ae549a465eee78f92ecb74644ad90c3c58ce65f19c68baf85878a10ef73a',
      ),
    ],
  }),
  qwen(true),
  qwen(false),
];

/** 只有明确符合许可白名单的权重可以在默认目录中推荐和下载。 */
export const RECOMMENDED_LOCAL_MODELS = LOCAL_MODEL_CATALOG.filter(
  (model) => model.licenseSpdx === 'Apache-2.0' || model.licenseSpdx === 'MIT',
);
