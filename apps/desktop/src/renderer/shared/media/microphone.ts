import { encodeFloat32MonoToWav } from './wav-recorder';

// 保持与口播抽屉相同的 48 MiB 单声道 PCM16 上限，为 WAV 头预留空间。
const MAX_SAMPLES = (48 * 1024 * 1024) / 2;

/** 请求卡录音只保存在内存中，用户确认后才把 WAV 交给宿主。 */
export interface Recording {
  bytes: Uint8Array;
  seconds: number;
  capped: boolean;
}

/** 返回主动停止入口。取消时丢弃未完成的录音，迟到的麦克风授权也必须立即释放。 */
export async function recordMicrophone(
  signal: AbortSignal,
  finish: (recording: Recording | undefined) => void,
) {
  const context = new AudioContext();
  let stream: MediaStream | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let processor: ScriptProcessorNode | undefined;
  const chunks: Float32Array[] = [];
  let count = 0;
  function release() {
    signal.removeEventListener('abort', release);
    if (processor) {
      processor.onaudioprocess = null;
      processor.disconnect();
    }
    source?.disconnect();
    stream?.getTracks().forEach((track) => track.stop());
    void context.close().catch(() => undefined);
  }
  function stop() {
    if (signal.aborted || !processor) return;
    release();
    processor = undefined;
    finish(
      count
        ? {
            bytes: encodeFloat32MonoToWav(chunks, context.sampleRate),
            seconds: count / context.sampleRate,
            capped: count === MAX_SAMPLES,
          }
        : undefined,
    );
  }
  signal.addEventListener('abort', release, { once: true });
  try {
    await context.resume();
    signal.throwIfAborted();
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (signal.aborted) {
      stream.getTracks().forEach((track) => track.stop());
      signal.throwIfAborted();
    }
    source = context.createMediaStreamSource(stream);
    processor = context.createScriptProcessor(4096, 1, 1);
    // 只复制输入，不写输出，避免麦克风回授。
    processor.onaudioprocess = (event) => {
      if (signal.aborted || !processor) return;
      const samples = event.inputBuffer.getChannelData(0).subarray(0, MAX_SAMPLES - count);
      chunks.push(new Float32Array(samples));
      count += samples.length;
      if (count === MAX_SAMPLES) stop();
    };
    source.connect(processor);
    processor.connect(context.destination);
    return stop;
  } catch (error) {
    if (!signal.aborted) release();
    throw error;
  }
}
