import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  VOICE_INPUT_SAMPLE_RATE,
  VOICE_INPUT_SECONDS,
  type SpeechRecognitionSummary,
  type VoiceInput,
  type VoiceNoteTarget,
} from '@linetest/contracts';
import { recordMicrophone, type Recording } from '../../shared/media/microphone';

type VoiceState =
  | { status: 'idle'; capped?: boolean }
  | { status: 'unconfigured' | 'opening' }
  | { status: 'recording'; seconds: number; level: number }
  | { status: 'confirm'; origin: string; capped: boolean }
  | { status: 'recognizing'; capped: boolean }
  | { status: 'failed'; message: string; retry: boolean };

type Gesture = 'keyboard' | number;
interface Session {
  controller: AbortController;
  target: VoiceNoteTarget | undefined;
  cloud: SpeechRecognitionSummary['voiceCloud'];
  gesture?: Gesture;
  stop?: () => void;
  recording?: Recording;
  requestId?: string;
  retried?: boolean;
}

/** 单次按住只持有一个采集流。松开、取消和卸载可能早于系统授权或识别结果。 */
export function useVoiceInput(
  workId: string | undefined,
  conversationId: string | undefined,
  recognition: SpeechRecognitionSummary,
  freeze: () => VoiceNoteTarget | undefined,
  append: (text: string, target: VoiceNoteTarget | undefined) => void,
) {
  const [state, setState] = useState<VoiceState>({ status: 'idle' });
  const active = useRef<Session | undefined>(undefined);
  function cancel() {
    const session = active.current;
    active.current = undefined;
    session?.controller.abort();
    if (session?.requestId)
      void window.linetest
        .dispatch({ type: 'cancel_voice_input', requestId: session.requestId })
        .catch(() => undefined);
    setState({ status: 'idle' });
  }
  useLayoutEffect(() => {
    function blur() {
      if (active.current?.gesture !== undefined) cancel();
    }
    function escape(e: globalThis.KeyboardEvent) {
      if (e.key === 'Escape' && active.current && !e.defaultPrevented) {
        e.preventDefault();
        cancel();
      }
    }
    window.addEventListener('blur', blur);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('blur', blur);
      window.removeEventListener('keydown', escape);
      cancel();
    };
  }, [workId, conversationId]);

  async function recognize(consent?: 'once' | 'always') {
    const session = active.current;
    if (!session?.recording || session.requestId || !workId) return;
    const { recording, cloud } = session;
    const { capped } = recording;
    if (cloud && !cloud.allowed && !consent) {
      setState({ status: 'confirm', origin: cloud.origin, capped });
      return;
    }
    setState({ status: 'recognizing', capped });
    try {
      const requestId = crypto.randomUUID();
      session.requestId = requestId;
      const input: VoiceInput = {
        requestId,
        workId,
        conversationId,
        bytes: recording.bytes.slice(),
        ...(cloud && { cloud: { endpointId: cloud.endpointId, consent } }),
      };
      if (!window.linetest.recognizeVoice) throw new Error('当前版本无法识别语音');
      const text = await window.linetest.recognizeVoice(input);
      if (active.current !== session) return;
      active.current = undefined;
      setState({ status: 'idle', capped });
      append(text, session.target);
    } catch (error) {
      if (active.current !== session) return;
      delete session.requestId;
      const retry = !session.retried;
      if (!retry) active.current = undefined;
      const message =
        error instanceof Error
          ? error.message.replace(/^Error invoking remote method .*?: Error: /, '')
          : '语音识别失败';
      setState({ status: 'failed', message, retry });
    }
  }

  function retry() {
    const session = active.current;
    if (!session?.recording || session.retried) return;
    session.retried = true;
    // 只有同一服务已保存授权才能跳过再次确认。
    if (session.cloud && recognition.voiceCloud?.endpointId === session.cloud.endpointId)
      session.cloud = recognition.voiceCloud;
    void recognize();
  }

  async function start(gesture: Gesture) {
    if (!workId || active.current) return;
    const local = recognition.driver === 'mcp' && recognition.configured;
    if (!local && !recognition.voiceCloud) {
      setState({ status: 'unconfigured' });
      return;
    }
    const session: Session = {
      controller: new AbortController(),
      gesture,
      target: freeze(),
      cloud: local ? undefined : recognition.voiceCloud,
    };
    active.current = session;
    setState({ status: 'opening' });
    try {
      const stop = await recordMicrophone(
        session.controller.signal,
        (recording) => {
          if (active.current !== session) return;
          delete session.stop;
          delete session.gesture;
          if (!recording) {
            active.current = undefined;
            setState({
              status: 'failed',
              message: '没有录到声音，请按住说话后再松开。',
              retry: false,
            });
            return;
          }
          session.recording = recording;
          void recognize();
        },
        {
          sampleRate: VOICE_INPUT_SAMPLE_RATE,
          maxSeconds: VOICE_INPUT_SECONDS,
          onLevel: (seconds, level) => {
            if (active.current === session) setState({ status: 'recording', seconds, level });
          },
        },
      );
      if (active.current !== session) return;
      session.stop = stop;
      setState({ status: 'recording', seconds: 0, level: 0 });
    } catch (error) {
      if (active.current !== session) return;
      active.current = undefined;
      const denied =
        error instanceof Error && ['NotAllowedError', 'SecurityError'].includes(error.name);
      setState({
        status: 'failed',
        retry: false,
        message: denied
          ? '请在系统设置中允许 Linetest 使用麦克风。'
          : '无法使用麦克风，请检查设备后重试。',
      });
    }
  }

  function release(gesture: Gesture, discard = false) {
    const session = active.current;
    if (session?.gesture !== gesture) return;
    if (discard || !session.stop) cancel();
    else session.stop();
  }

  function keyDown(e: KeyboardEvent) {
    if (
      e.key !== ' ' ||
      e.nativeEvent.isComposing ||
      e.altKey ||
      e.metaKey ||
      e.ctrlKey ||
      e.shiftKey
    )
      return;
    e.preventDefault();
    if (!e.repeat) void start('keyboard');
  }

  return {
    state,
    start,
    release,
    cancel,
    retry,
    recognize,
    keyDown,
    busy: ['opening', 'recording', 'recognizing', 'confirm'].includes(state.status),
  };
}
