import { lstatSync, realpathSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { NarrationWord, RecognitionTranscript, SpeechProfile } from '@linetest/contracts';
import type { LocalSpeechWorkerClient, TtsSettings } from '../../local-runtime/index.js';
import type { LocalModelManager } from '../../models/index.js';
import { kokoroSpeakerIds } from '../../models/recommended-catalog.js';
import { transcriptToNarrationWords } from '../../recognition/asr-protocol.js';
import {
  SpeechGatewayError,
  textValue,
  type SpeechProvider,
  type SpeechProviderRequest,
} from './types.js';

/** 对齐器只能读取本次合成的临时 WAV。未选择离线识别器时不发起任何网络请求。 */
export interface LocalModelSpeechDependencies {
  models: Pick<LocalModelManager, 'resolveInstalledModel'>;
  worker: Pick<LocalSpeechWorkerClient, 'synthesize'>;
  alignWithLocalAsr?: (
    wavPath: string,
    signal?: AbortSignal,
  ) => Promise<RecognitionTranscript | NarrationWord[] | undefined>;
}

function speakerId(settings: TtsSettings, voice: string) {
  if (!voice) return 0;
  const preset = settings.architecture === 'kokoro' ? kokoroSpeakerIds.get(voice) : undefined;
  if (preset !== undefined) return preset;
  const value = Number(voice);
  if (!/^\d+$/.test(voice) || !Number.isSafeInteger(value))
    throw new SpeechGatewayError('请选择有效的本地音色', 'invalid_input');
  return value;
}

function reference(profile: SpeechProfile) {
  const path = textValue(profile.extra?.refAudioPath);
  const refText = textValue(profile.extra?.refText);
  if (
    !path ||
    !isAbsolute(path) ||
    !/\.wav$/i.test(path) ||
    !refText ||
    !lstatSync(path, { throwIfNoEntry: false })?.isFile()
  )
    throw new SpeechGatewayError('请提供已授权的参考 WAV 和对应原文');
  return { refAudioPath: realpathSync.native(path), refText };
}

function ttsSettings(
  models: LocalModelSpeechDependencies['models'],
  profile: SpeechProfile,
): TtsSettings {
  if (!profile.localModelId) throw new SpeechGatewayError('请选择已安装的本地配音模型');
  const { settings } = models.resolveInstalledModel(profile.localModelId);
  switch (settings.architecture) {
    case 'paraformer':
    case 'sensevoice':
      throw new SpeechGatewayError('所选模型不支持配音');
    case 'qwen3_tts_mlx':
      throw new SpeechGatewayError('Qwen3-TTS MLX 需要 Apple 芯片，请通过本地 MCP 语音服务使用');
    default:
      return settings;
  }
}

async function align(deps: LocalModelSpeechDependencies, wavPath: string, signal?: AbortSignal) {
  try {
    const result = await deps.alignWithLocalAsr?.(wavPath, signal);
    if (!result || Array.isArray(result)) return result;
    // 只有句级结果时不要将整句伪装成逐词时间戳。
    return transcriptToNarrationWords({
      ...result,
      segments: result.segments.filter((s) => s.words.length),
    });
  } catch {
    // 辅助识别失败不能丢掉已经合成的音频。调用方取消在返回前单独处理。
    return undefined;
  }
}

async function synthesize(deps: LocalModelSpeechDependencies, req: SpeechProviderRequest) {
  const { text, profile, speed, signal } = req;
  const tts = ttsSettings(deps.models, profile);
  const sid = speakerId(tts, req.voice.trim() || profile.voice?.trim() || '');
  const clone = tts.architecture === 'zipvoice' ? reference(profile) : {};
  const directory = await mkdtemp(join(tmpdir(), 'linetest-local-tts-'));
  const outputWavPath = join(directory, 'speech.wav');
  try {
    await deps.worker.synthesize({ tts, text, speed, sid, outputWavPath, ...clone }, signal);
    const wav = await readFile(outputWavPath, { signal });
    const words = await align(deps, outputWavPath, signal);
    if (signal?.aborted) throw new DOMException('本地语音请求已中止', 'AbortError');
    return { wav, ...(words?.length && { words }) };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** 模型按请求解析，不能让上一次加载的音色或权重覆盖当前配置。 */
export function createLocalModelSpeechProvider(deps: LocalModelSpeechDependencies): SpeechProvider {
  return {
    driver: 'local_model',
    supportsTimestamps: Boolean(deps.alignWithLocalAsr),
    endpointOrigin: () => undefined,
    isConfigured(profile) {
      try {
        const model = ttsSettings(deps.models, profile);
        if (model.architecture === 'zipvoice') reference(profile);
        return true;
      } catch {
        return false;
      }
    },
    synthesize: (req) => synthesize(deps, req),
  };
}
