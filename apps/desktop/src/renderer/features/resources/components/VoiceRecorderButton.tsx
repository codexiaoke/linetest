import { useLayoutEffect, useRef, useState } from 'react';
import { Mic01Icon } from '@hugeicons/core-free-icons';
import type { Send } from '../../../shared/model';
import { Button, Icon } from '../../../shared/ui';
import {
  attachCaptureProcessor,
  formatElapsedTime,
  isVoiceRecordingSupported,
  microphoneError,
  releaseVoiceCapture,
  saveVoiceCapture,
  type RecorderState,
  type VoiceCapture,
} from '../model/voice-recorder';
import s from './VoiceRecorderButton.module.css';

function recorderButtonLabel(state: RecorderState, elapsedSeconds: number): string {
  if (state.status === 'recording') return '停止录音 ' + formatElapsedTime(elapsedSeconds);
  if (state.status === 'requesting') return '等待麦克风授权…';
  if (state.status === 'saving') return '正在保存口播…';
  return '录制口播';
}

function isRecorderButtonDisabled(
  state: RecorderState,
  disabled: boolean,
  startBlocked: boolean,
): boolean {
  if (disabled || state.status === 'requesting' || state.status === 'saving') return true;
  return state.status !== 'recording' && startBlocked;
}

function isCapacityCappedNotice(state: RecorderState): boolean {
  return (state.status === 'saving' || state.status === 'idle') && Boolean(state.capped);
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
  const current = useRef<VoiceCapture | undefined>(undefined);
  const pendingSave = useRef<VoiceCapture | undefined>(undefined);
  const [state, setState] = useState<RecorderState>({ status: 'idle' });
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useLayoutEffect(() => {
    if (disabled) setState({ status: 'idle' });
    return () => {
      pendingSave.current = undefined;
      const capture = current.current;
      current.current = undefined;
      if (capture) releaseVoiceCapture(capture);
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

  async function stop(capture: VoiceCapture | undefined, capped = false) {
    if (!capture || current.current !== capture) return;
    current.current = undefined;
    releaseVoiceCapture(capture);
    if (!capture.chunks.length) {
      setState({ status: 'error', message: '没有采集到声音，请重新录音。' });
      return;
    }
    pendingSave.current = capture;
    setState({ status: 'saving', capped });
    const saved = await saveVoiceCapture(send, capture);
    if (pendingSave.current !== capture) return;
    pendingSave.current = undefined;
    setState(saved ? { status: 'idle', capped } : { status: 'error', message: '口播保存失败。' });
  }

  async function start() {
    if (disabled || startBlocked || current.current) return;
    if (!isVoiceRecordingSupported()) {
      setState({ status: 'error', message: '当前环境不支持麦克风录音。' });
      return;
    }
    setState({ status: 'requesting' });
    let capture: VoiceCapture | undefined;
    try {
      const context = new AudioContext();
      const active: VoiceCapture = {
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
      attachCaptureProcessor(
        active,
        stream,
        () => current.current === active,
        () => void stop(active, true),
      );
      setElapsedSeconds(0);
      setState({ status: 'recording', startedMs: performance.now() });
    } catch (error) {
      if (capture !== current.current) return;
      current.current = undefined;
      if (capture) releaseVoiceCapture(capture);
      setState({ status: 'error', message: microphoneError(error) });
    }
  }

  const recording = state.status === 'recording';
  return (
    <>
      <Button
        size="xs"
        disabled={isRecorderButtonDisabled(state, disabled, startBlocked)}
        variant={recording ? 'danger' : 'subtle'}
        onClick={() => void (recording ? stop(current.current) : start())}
      >
        <Icon icon={Mic01Icon} size={13} />
        {recorderButtonLabel(state, elapsedSeconds)}
      </Button>
      {isCapacityCappedNotice(state) && <span role="status">录音已达到容量上限，已自动停止。</span>}
      {state.status === 'error' && (
        <span role="alert" className={s.audioError}>
          {state.message}
        </span>
      )}
    </>
  );
}
