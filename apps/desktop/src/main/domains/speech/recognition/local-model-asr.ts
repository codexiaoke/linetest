import {
  TICKS_PER_SECOND,
  type SpeechRecognitionLanguage,
  type RecognitionTranscript,
} from '@linetest/contracts';
import type { LocalSpeechWorkerClient } from '../local-runtime/index.js';
import type { LocalModelManager } from '../models/index.js';
import { parseAsrPayload } from './asr-protocol.js';

/** 由识别服务提供已授权的 WAV。未指定识别模型时不允许自动改用其他驱动。 */
export interface LocalModelAsrRequest {
  models: Pick<LocalModelManager, 'resolveInstalledModel'>;
  worker: Pick<LocalSpeechWorkerClient, 'transcribe'>;
  wavPath: string;
  modelId: string;
  language?: SpeechRecognitionLanguage;
  signal?: AbortSignal | undefined;
}

function timing(item: { text: string; startMs: number; endMs: number }) {
  return { text: item.text, start: item.startMs / 1000, end: item.endMs / 1000 };
}

/** 探测和转写共用同一套模型解析，不能把配音权重交给识别器。 */
function asrSettings(models: LocalModelAsrRequest['models'], modelId: string) {
  if (!modelId.trim()) throw new Error('请选择本地语音识别模型');
  const { settings } = models.resolveInstalledModel(modelId);
  if (settings.architecture !== 'sensevoice' && settings.architecture !== 'paraformer')
    throw new Error('所选模型不支持语音识别');
  return settings;
}

/** 工作台摘要只读缓存，连接测试则在本机实际加载一次权重，不发送音频。 */
export function createLocalAsr(
  models: LocalModelAsrRequest['models'],
  worker: Pick<LocalSpeechWorkerClient, 'loadAsr' | 'transcribe'>,
  isConfigured: (modelId: string) => boolean,
) {
  return {
    isConfigured,
    async testConnection(modelId: string, signal: AbortSignal) {
      await worker.loadAsr(asrSettings(models, modelId), signal);
      return '本地离线识别就绪';
    },
    transcribe: (input: Omit<LocalModelAsrRequest, 'models' | 'worker'>) =>
      transcribeWithLocalModel({ models, worker, ...input }),
  };
}

/** 原生时间相对整段 WAV。复用协议解析器统一排序、裁剪到前项末尾并执行 RecognitionTranscriptSchema 校验。 */
export async function transcribeWithLocalModel(
  input: LocalModelAsrRequest,
): Promise<RecognitionTranscript> {
  const { models, worker, wavPath, modelId, language = 'auto', signal } = input;
  const settings = asrSettings(models, modelId);
  const result = await worker.transcribe({ wavPath, asr: { ...settings, language } }, signal);
  const durationTicks = Math.round(result.durationMs * (TICKS_PER_SECOND / 1000));
  if (!Number.isSafeInteger(durationTicks) || durationTicks < 0)
    throw new Error('本地识别音频时长无效');
  return parseAsrPayload(
    {
      language,
      engine: { name: 'sherpa-onnx', model: modelId },
      segments: result.segments.map((segment) => ({
        ...timing(segment),
        words: segment.words.map(timing),
      })),
    },
    { maxDurationTicks: durationTicks },
  );
}
