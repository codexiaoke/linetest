import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { recordMicrophone, type Recording } from '../../../shared/media/microphone';
import { primitives } from '../../../shared/styles';
import { Button } from '../../../shared/ui';

type RecorderState =
  | { status: 'idle' | 'requesting' }
  | { status: 'recording'; stop: () => void }
  | { status: 'review'; recording: Recording };

/** 导演请求录口播卡的麦克风采集与试听控制条，面板隐藏或卸载时立即释放设备与试听句柄。 */
export function UserRequestVoiceControls({
  submit,
}: {
  submit: (action: 'decline' | Recording) => void;
}) {
  const capture = useRef<AbortController | undefined>(undefined);
  const preview = useRef<HTMLAudioElement | undefined>(undefined);
  const [state, setState] = useState<RecorderState>({ status: 'idle' });
  const [error, setError] = useState('');

  const stopPreview = useCallback(() => {
    const player = preview.current;
    if (!player) return;
    preview.current = undefined;
    player.pause();
    URL.revokeObjectURL(player.src);
  }, []);

  const cancel = useCallback(() => {
    capture.current?.abort();
    capture.current = undefined;
    stopPreview();
  }, [stopPreview]);

  // 侧栏用 React Activity 折叠，隐藏和卸载都回收采集与试听，重开时不能保留录音中状态。
  useLayoutEffect(
    () => () => {
      cancel();
      setState((previous) => (previous.status === 'review' ? previous : { status: 'idle' }));
    },
    [cancel],
  );

  async function start() {
    cancel();
    setError('');
    setState({ status: 'requesting' });
    const controller = new AbortController();
    capture.current = controller;
    try {
      const stop = await recordMicrophone(controller.signal, (recording) => {
        capture.current = undefined;
        if (recording) setState({ status: 'review', recording });
        else {
          setState({ status: 'idle' });
          setError('没有采集到声音，请重新录音。');
        }
      });
      if (!controller.signal.aborted) setState({ status: 'recording', stop });
    } catch {
      if (controller.signal.aborted) return;
      capture.current = undefined;
      setState({ status: 'idle' });
      setError('无法使用麦克风，请检查设备或权限后重试。');
    }
  }

  function listen({ bytes }: Recording) {
    stopPreview();
    setError('');
    const wav = new Blob([new Uint8Array(bytes)], { type: 'audio/wav' });
    const player = new Audio(URL.createObjectURL(wav));
    preview.current = player;
    player.onended = () => {
      if (preview.current === player) stopPreview();
    };
    void player.play().catch(() => {
      if (preview.current !== player) return;
      stopPreview();
      setError('无法试听这段录音。');
    });
  }

  return (
    <>
      {state.status === 'review' && (
        <p role="status">
          {state.recording.seconds.toFixed(1)} 秒
          {state.recording.capped && ' · 录音已达到容量上限，已自动停止。'}
        </p>
      )}
      {error && (
        <p role="alert" className={primitives.danger}>
          {error}
        </p>
      )}
      <div className={primitives.row}>
        {(state.status === 'idle' || state.status === 'requesting') && (
          <Button
            variant="primary"
            disabled={state.status === 'requesting'}
            onClick={() => void start()}
          >
            {state.status === 'requesting' ? '等待麦克风授权…' : '开始录音'}
          </Button>
        )}
        {state.status === 'recording' && (
          <Button variant="danger" onClick={state.stop}>
            停止
          </Button>
        )}
        {state.status === 'review' && (
          <>
            <Button variant="subtle" onClick={() => listen(state.recording)}>
              试听
            </Button>
            <Button onClick={() => void start()}>重录</Button>
            <Button
              variant="primary"
              onClick={() => {
                stopPreview();
                submit(state.recording);
              }}
            >
              用这段
            </Button>
          </>
        )}
        <Button
          onClick={() => {
            cancel();
            setState({ status: 'idle' });
            submit('decline');
          }}
        >
          先不了
        </Button>
      </div>
    </>
  );
}
