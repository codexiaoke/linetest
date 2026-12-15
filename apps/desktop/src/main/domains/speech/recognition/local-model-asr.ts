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

/** 原生时间相对整段 WAV。复用协议解析器统一排序、裁剪到前项末尾并执行 RecognitionTranscriptSchema 校验。 */
export async function transcribeWithLocalModel(
  input: LocalModelAsrRequest,
): Promise<RecognitionTranscript> {
  const { models, worker, wavPath, modelId, language = 'auto', signal } = input;
  if (!modelId.trim()) throw new Error('请选择本地语音识别模型');
  const { settings } = models.resolveInstalledModel(modelId);
  if (settings.architecture !== 'sensevoice' && settings.architecture !== 'paraformer')
    throw new Error('所选模型不支持语音识别');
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
