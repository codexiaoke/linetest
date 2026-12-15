import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import {
  VOICE_INPUT_SAMPLE_RATE,
  VOICE_INPUT_SECONDS,
  type SpeechRecognitionSummary,
  type VoiceInput,
  type VoiceNoteTarget,
} from '@linetest/contracts';
import { recordMicrophone, type Recording } from '../../../shared/media/microphone';
import { userError } from '../../../shared/model';

export type VoiceState =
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

export interface UseVoiceInputOptions {
  readonly workId: string | undefined;
  readonly conversationId: string | undefined;
  readonly recognition: SpeechRecognitionSummary;
  readonly freeze: () => VoiceNoteTarget | undefined;
  readonly append: (text: string, target: VoiceNoteTarget | undefined) => void;
}

interface VoiceRuntime extends UseVoiceInputOptions {
  readonly active: RefObject<Session | undefined>;
  readonly setState: (state: VoiceState) => void;
}

function micErrorMessage(error: unknown): string {
  const denied =
    error instanceof Error && ['NotAllowedError', 'SecurityError'].includes(error.name);
  return denied ? '请在系统设置中允许 Linetest 使用麦克风。' : '无法使用麦克风，请检查设备后重试。';
}

function isSpaceTrigger(e: KeyboardEvent): boolean {
  return (
    e.key === ' ' &&
    !e.nativeEvent.isComposing &&
    !e.altKey &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.shiftKey
  );
}

async function recognizeSession(rt: VoiceRuntime, consent?: 'once' | 'always'): Promise<void> {
  const session = rt.active.current;
  if (!session?.recording || session.requestId || !rt.workId) return;
  const { capped } = session.recording;
  if (session.cloud && !session.cloud.allowed && !consent) {
    rt.setState({ status: 'confirm', origin: session.cloud.origin, capped });
    return;
  }
  rt.setState({ status: 'recognizing', capped });
  try {
    const requestId = crypto.randomUUID();
    session.requestId = requestId;
    const input: VoiceInput = {
      requestId,
      workId: rt.workId,
      conversationId: rt.conversationId,
      bytes: session.recording.bytes.slice(),
      ...(session.cloud && { cloud: { endpointId: session.cloud.endpointId, consent } }),
    };
    if (!window.linetest.recognizeVoice) throw new Error('当前版本无法识别语音');
    const text = await window.linetest.recognizeVoice(input);
    if (rt.active.current !== session) return;
    rt.active.current = undefined;
    rt.setState({ status: 'idle', capped });
    rt.append(text, session.target);
  } catch (error) {
    if (rt.active.current !== session) return;
    delete session.requestId;
    const retry = !session.retried;
    if (!retry) rt.active.current = undefined;
    rt.setState({ status: 'failed', message: userError(error, '语音识别失败，请重试。'), retry });
  }
}

async function startSession(rt: VoiceRuntime, gesture: Gesture): Promise<void> {
  if (!rt.workId || rt.active.current) return;
  const local = rt.recognition.driver !== 'openai_plugin' && rt.recognition.configured;
  if (!local && !rt.recognition.voiceCloud) {
    rt.setState({ status: 'unconfigured' });
    return;
  }
  const session: Session = {
    controller: new AbortController(),
    gesture,
    target: rt.freeze(),
    cloud: local ? undefined : rt.recognition.voiceCloud,
  };
  rt.active.current = session;
  rt.setState({ status: 'opening' });
  try {
    const stop = await recordMicrophone(
      session.controller.signal,
      (recording) => {
        if (rt.active.current !== session) return;
        delete session.stop;
        delete session.gesture;
        if (!recording) {
          rt.active.current = undefined;
          rt.setState({
            status: 'failed',
            message: '没有录到声音，请按住说话后再松开。',
            retry: false,
          });
          return;
        }
        session.recording = recording;
        void recognizeSession(rt);
      },
      {
        sampleRate: VOICE_INPUT_SAMPLE_RATE,
        maxSeconds: VOICE_INPUT_SECONDS,
        onLevel: (seconds, level) => {
          if (rt.active.current === session) rt.setState({ status: 'recording', seconds, level });
        },
      },
    );
    if (rt.active.current !== session) return;
    session.stop = stop;
    rt.setState({ status: 'recording', seconds: 0, level: 0 });
  } catch (error) {
    if (rt.active.current !== session) return;
    rt.active.current = undefined;
    rt.setState({ status: 'failed', retry: false, message: micErrorMessage(error) });
  }
}

function useVoiceWindowCleanup(
  active: RefObject<Session | undefined>,
  cancel: () => void,
  workId: string | undefined,
  conversationId: string | undefined,
) {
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
  }, [active, cancel, workId, conversationId]);
}

/** 单次按住只持有一个采集流。松开、取消和卸载可能早于系统授权或识别结果。 */
export function useVoiceInput(options: UseVoiceInputOptions) {
  const [state, setState] = useState<VoiceState>({ status: 'idle' });
  const active = useRef<Session | undefined>(undefined);
  const rt: VoiceRuntime = { ...options, active, setState };

  const cancel = useCallback(() => {
    const session = active.current;
    active.current = undefined;
    session?.controller.abort();
    if (session?.requestId) {
      void window.linetest
        .dispatch({ type: 'cancel_voice_input', requestId: session.requestId })
        .catch(() => undefined);
    }
    setState({ status: 'idle' });
  }, []);

  useVoiceWindowCleanup(active, cancel, options.workId, options.conversationId);

  function retry() {
    const session = active.current;
    if (!session?.recording || session.retried) return;
    session.retried = true;
    // 只有同一服务已保存授权才能跳过再次确认。
    const cloud = options.recognition.voiceCloud;
    if (session.cloud && cloud?.endpointId === session.cloud.endpointId) session.cloud = cloud;
    void recognizeSession(rt);
  }

  function release(gesture: Gesture, discard = false) {
    const session = active.current;
    if (session?.gesture !== gesture) return;
    if (discard || !session.stop) cancel();
    else session.stop();
  }

  function keyDown(e: KeyboardEvent) {
    if (!isSpaceTrigger(e)) return;
    e.preventDefault();
    if (!e.repeat) void startSession(rt, 'keyboard');
  }

  return {
    state,
    start: (gesture: Gesture) => startSession(rt, gesture),
    release,
    cancel,
    retry,
    recognize: (consent?: 'once' | 'always') => recognizeSession(rt, consent),
    keyDown,
    busy: ['opening', 'recording', 'recognizing', 'confirm'].includes(state.status),
  };
}
