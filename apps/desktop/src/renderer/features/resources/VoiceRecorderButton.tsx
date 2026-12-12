import { useLayoutEffect, useRef, useState } from 'react';
import { Mic01Icon } from '@hugeicons/core-free-icons';
import type { Send } from '../../shared/model';
import { Button, Icon } from '../../shared/ui';
import { bytesToBase64, encodeFloat32MonoToWav } from '../../shared/media/wav-recorder';
import s from './ScriptTab.module.css';

type Capture = {
  startTick: number;
  clipId: string | undefined;
  chunks: Float32Array[];
  pcmBytes: number;
  context: AudioContext;
  stream?: MediaStream;
  source?: MediaStreamAudioSourceNode;
  processor?: ScriptProcessorNode;
};

type RecorderState =
  | { status: 'idle' | 'requesting' | 'saving'; capped?: boolean }
  | { status: 'recording'; startedMs: number }
  | { status: 'error'; message: string };

// PCM16 单声道每帧两字节，预留 WAV 头和主进程 50 MiB 上限之间的空间。
const maxPcmBytes = 48 * 1024 * 1024;
const sampleBytes = 2;

function releaseCapture(capture: Capture) {
  if (capture.processor) {
    capture.processor.onaudioprocess = null;
    capture.processor.disconnect();
  }
  capture.source?.disconnect();
  capture.stream?.getTracks().forEach((track) => track.stop());
  void capture.context.close().catch(() => undefined);
}

function microphoneError(error: unknown) {
  if (error instanceof Error) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError')
      return '麦克风权限未开启，请在系统设置中允许 Linetest 使用麦克风。';
    if (error.name === 'NotFoundError') return '未找到可用的麦克风，请连接设备后重试。';
  }
  return '无法使用麦克风，请检查设备或权限后重试。';
}

/** 在开始录音时冻结片段和播放头，停止或离开面板时立即释放麦克风。 */
export function VoiceRecorderButton({
  send,
  tick,
  selectedVoiceClipId,
  disabled,
  startBlocked,
}: {
  send: Send;
  tick: number;
  selectedVoiceClipId: string | undefined;
  disabled: boolean;
  startBlocked: boolean;
}) {
  const current = useRef<Capture | undefined>(undefined);
  const pendingSave = useRef<Capture | undefined>(undefined);
  const [state, setState] = useState<RecorderState>({ status: 'idle' });
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useLayoutEffect(() => {
    if (disabled) setState({ status: 'idle' });
    return () => {
      pendingSave.current = undefined;
      const capture = current.current;
      current.current = undefined;
      if (capture) releaseCapture(capture);
    };
  }, [disabled]);

  const startedMs = state.status === 'recording' ? state.startedMs : undefined;
  useLayoutEffect(() => {
    if (startedMs === undefined) return;
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.floor((performance.now() - startedMs) / 1000));
    }, 250);
    return () => window.clearInterval(timer);
  }, [startedMs]);

  async function start() {
    if (disabled || startBlocked || current.current) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined') {
      setState({ status: 'error', message: '当前环境不支持麦克风录音。' });
      return;
    }
    setState({ status: 'requesting' });
    let capture: Capture | undefined;
    try {
      const context = new AudioContext();
      const active: Capture = {
        startTick: tick,
        clipId: selectedVoiceClipId,
        chunks: [],
        pcmBytes: 0,
        context,
      };
      current.current = capture = active;
      const request = navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
        // 授权对话框可能在面板关闭后才返回，迟到的流也必须释放所有轨道。
        if (current.current === active) active.stream = stream;
        else stream.getTracks().forEach((track) => track.stop());
        return stream;
      });
      const [stream] = await Promise.all([request, context.resume()]);
      if (current.current !== active) return;
      active.source = context.createMediaStreamSource(stream);
      // 单声道输入由 Web Audio 混合。输出保持静音，避免把麦克风声音送回扬声器。
      active.processor = context.createScriptProcessor(4096, 1, 1);
      active.processor.onaudioprocess = (event) => {
        if (current.current !== active) return;
        const samples = event.inputBuffer.getChannelData(0);
        const count = Math.min(samples.length, (maxPcmBytes - active.pcmBytes) / sampleBytes);
        if (count) active.chunks.push(new Float32Array(samples.subarray(0, count)));
        active.pcmBytes += count * sampleBytes;
        if (active.pcmBytes === maxPcmBytes) void stop(active, true);
      };
      active.source.connect(active.processor);
      active.processor.connect(context.destination);
      setElapsedSeconds(0);
      setState({ status: 'recording', startedMs: performance.now() });
    } catch (error) {
      if (capture !== current.current) return;
      current.current = undefined;
      if (capture) releaseCapture(capture);
      setState({ status: 'error', message: microphoneError(error) });
    }
  }

  async function stop(capture: Capture | undefined, capped = false) {
    if (!capture || current.current !== capture) return;
    current.current = undefined;
    releaseCapture(capture);
    if (!capture.chunks.length) {
      setState({ status: 'error', message: '没有采集到声音，请重新录音。' });
      return;
    }
    pendingSave.current = capture;
    setState({ status: 'saving', capped });
    let saved = false;
    try {
      const bytes = encodeFloat32MonoToWav(capture.chunks, capture.context.sampleRate);
      saved = await send({
        type: 'save_recorded_voice',
        wavBase64: bytesToBase64(bytes),
        startTick: capture.startTick,
        ...(capture.clipId ? { clipId: capture.clipId } : {}),
        autoAlign: true,
      });
    } catch {
      saved = false;
    } finally {
      if (pendingSave.current === capture) {
        pendingSave.current = undefined;
        setState(
          saved ? { status: 'idle', capped } : { status: 'error', message: '口播保存失败。' },
        );
      }
    }
  }

  const mins = String(Math.floor(elapsedSeconds / 60)).padStart(2, '0');
  const secs = String(elapsedSeconds % 60).padStart(2, '0');

  return (
    <>
      <Button
        size="xs"
        disabled={
          disabled ||
          state.status === 'requesting' ||
          state.status === 'saving' ||
          (state.status !== 'recording' && startBlocked)
        }
        variant={state.status === 'recording' ? 'danger' : 'subtle'}
        onClick={() => void (state.status === 'recording' ? stop(current.current) : start())}
      >
        <Icon icon={Mic01Icon} size={13} />
        {state.status === 'recording' && '停止录音 ' + mins + ':' + secs}
        {state.status === 'requesting' && '等待麦克风授权…'}
        {state.status === 'saving' && '正在保存口播…'}
        {(state.status === 'idle' || state.status === 'error') && '录制口播'}
      </Button>
      {(state.status === 'saving' || state.status === 'idle') && state.capped && (
        <span role="status">录音已达到容量上限，已自动停止。</span>
      )}
      {state.status === 'error' && (
        <span role="alert" className={s.audioError}>
          {state.message}
        </span>
      )}
    </>
  );
}
