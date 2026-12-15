import type { Send } from '../../../shared/model';
import { bytesToBase64, encodeFloat32MonoToWav } from '../../../shared/media/wav-recorder';

export type VoiceCapture = {
  startTick: number;
  clipId: string | undefined;
  chunks: Float32Array[];
  pcmBytes: number;
  context: AudioContext;
  stream?: MediaStream;
  source?: MediaStreamAudioSourceNode;
  processor?: ScriptProcessorNode;
};

export type RecorderState =
  | { status: 'idle' | 'requesting' | 'saving'; capped?: boolean }
  | { status: 'recording'; startedMs: number }
  | { status: 'error'; message: string };

// PCM16 单声道每帧两字节，预留 WAV 头和主进程 50 MiB 上限之间的空间。
export const MAX_PCM_BYTES = 48 * 1024 * 1024;
const SAMPLE_BYTES = 2;

export function releaseVoiceCapture(capture: VoiceCapture) {
  if (capture.processor) {
    capture.processor.onaudioprocess = null;
    capture.processor.disconnect();
  }
  capture.source?.disconnect();
  capture.stream?.getTracks().forEach((track) => track.stop());
  void capture.context.close().catch(() => undefined);
}

export function microphoneError(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError')
      return '麦克风权限未开启，请在系统设置中允许 Linetest 使用麦克风。';
    if (error.name === 'NotFoundError') return '未找到可用的麦克风，请连接设备后重试。';
  }
  return '无法使用麦克风，请检查设备或权限后重试。';
}

export function formatElapsedTime(elapsedSeconds: number): string {
  const mins = String(Math.floor(elapsedSeconds / 60)).padStart(2, '0');
  const secs = String(elapsedSeconds % 60).padStart(2, '0');
  return mins + ':' + secs;
}

export function isVoiceRecordingSupported(): boolean {
  return Boolean(navigator.mediaDevices?.getUserMedia) && typeof AudioContext !== 'undefined';
}

/** 将最新采样写入单声道缓冲，并在触及 48 MiB 容量上限时返回 true。 */
export function appendPcmSamples(capture: VoiceCapture, samples: Float32Array): boolean {
  const count = Math.min(samples.length, (MAX_PCM_BYTES - capture.pcmBytes) / SAMPLE_BYTES);
  if (count) capture.chunks.push(new Float32Array(samples.subarray(0, count)));
  capture.pcmBytes += count * SAMPLE_BYTES;
  return capture.pcmBytes === MAX_PCM_BYTES;
}

/** 挂载单声道录音处理器；输出保持静音，避免把麦克风声音送回扬声器。 */
export function attachCaptureProcessor(
  capture: VoiceCapture,
  stream: MediaStream,
  isCurrent: () => boolean,
  onCapped: () => void,
) {
  capture.source = capture.context.createMediaStreamSource(stream);
  capture.processor = capture.context.createScriptProcessor(4096, 1, 1);
  capture.processor.onaudioprocess = (event) => {
    if (!isCurrent()) return;
    if (appendPcmSamples(capture, event.inputBuffer.getChannelData(0))) onCapped();
  };
  capture.source.connect(capture.processor);
  capture.processor.connect(capture.context.destination);
}

/** 将采集到的 PCM 编码为 WAV 并提交宿主保存。 */
export async function saveVoiceCapture(send: Send, capture: VoiceCapture): Promise<boolean> {
  try {
    const bytes = encodeFloat32MonoToWav(capture.chunks, capture.context.sampleRate);
    return await send({
      type: 'save_recorded_voice',
      wavBase64: bytesToBase64(bytes),
      startTick: capture.startTick,
      ...(capture.clipId ? { clipId: capture.clipId } : {}),
      autoAlign: true,
    });
  } catch {
    return false;
  }
}
