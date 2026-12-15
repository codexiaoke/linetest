import { Link } from 'react-router';
import { Cancel01Icon, Mic01Icon, Note01Icon } from '@hugeicons/core-free-icons';
import { VOICE_INPUT_SECONDS, type RationalFps, type VoiceNoteTarget } from '@linetest/contracts';
import { clockTime, frameTick } from '../../../shared/model';
import { Button, Checkbox, Dialog, Icon, ProgressBar } from '../../../shared/ui';
import type { useVoiceInput, VoiceState } from './useVoiceInput';
import s from './VoiceInput.module.css';

type Voice = ReturnType<typeof useVoiceInput>;

/** 捕获原指针，移出按钮再松开也会停止；系统取消手势则直接丢弃。 */
export function VoiceButton({ voice, disabled }: { voice: Voice; disabled: boolean }) {
  const recording = voice.state.status === 'recording';
  return (
    <Button
      iconOnly
      variant="ghost"
      aria-label={recording ? '松开识别' : '按住说话'}
      title="按住说话，松开转为文字（输入框为空时也可按住空格）"
      className={s.mic}
      aria-pressed={recording}
      disabled={
        disabled ||
        voice.state.status === 'recognizing' ||
        (voice.state.status === 'failed' && voice.state.retry)
      }
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        void voice.start(e.pointerId);
      }}
      onPointerUp={(e) => voice.release(e.pointerId)}
      onPointerCancel={(e) => voice.release(e.pointerId, true)}
      onLostPointerCapture={(e) => voice.release(e.pointerId, true)}
      onKeyDown={voice.keyDown}
      onKeyUp={(e) => {
        if (e.key === ' ') voice.release('keyboard');
      }}
      onBlur={() => voice.release('keyboard', true)}
    >
      <Icon icon={Mic01Icon} size={16} />
    </Button>
  );
}

function VoiceConfirmDialog({
  origin,
  capped,
  cancel,
  recognize,
}: {
  origin: string;
  capped: boolean;
  cancel: () => void;
  recognize: (consent?: 'once' | 'always') => Promise<void>;
}) {
  return (
    <Dialog title="允许云端识别这段录音？" close={cancel}>
      <form
        className={s.confirm}
        onSubmit={(e) => {
          e.preventDefault();
          e.stopPropagation();
          void recognize(new FormData(e.currentTarget).has('remember') ? 'always' : 'once');
        }}
      >
        {capped && <span>已录满 {VOICE_INPUT_SECONDS} 秒，自动停止。</span>}
        <span>
          这段录音会发送到 <strong>{origin}</strong> 转成文字。你可以修改后再发给导演。
        </span>
        <Checkbox name="remember" value="yes" label="以后都允许此服务识别语音指令" />
        <div className={s.actions}>
          <Button onClick={cancel}>取消</Button>
          <Button type="submit" variant="primary">
            允许识别
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function VoiceStatusContent({ state, onRetry }: { state: VoiceState; onRetry: () => void }) {
  switch (state.status) {
    case 'unconfigured':
      return (
        <span>
          请先配置语音识别。<Link to="/settings/recognition">前往设置</Link>
        </span>
      );
    case 'opening':
      return <>正在打开麦克风…</>;
    case 'recording':
      return (
        <>
          <span className={s.recording}>
            录音中 00:{String(Math.floor(state.seconds)).padStart(2, '0')}
          </span>
          <div className={s.level}>
            <ProgressBar value={state.level} label="麦克风电平" />
          </div>
          <span>松开转文字</span>
        </>
      );
    case 'recognizing':
      return <>正在识别…</>;
    case 'failed':
      return (
        <>
          <span className={s.failure}>{state.message}</span>
          {state.retry && (
            <Button size="xs" variant="subtle" onClick={onRetry}>
              重试识别
            </Button>
          )}
        </>
      );
    default:
      return null;
  }
}

/** 录音不进作品；云端在松开后、本次上传之前确认。 */
export function VoiceStatus({ voice }: { voice: Voice }) {
  const { state, cancel } = voice;
  const capped = 'capped' in state && Boolean(state.capped);
  if (state.status === 'idle' && !capped) return null;
  if (state.status === 'confirm') {
    return (
      <VoiceConfirmDialog
        origin={state.origin}
        capped={state.capped}
        cancel={cancel}
        recognize={voice.recognize}
      />
    );
  }
  const dismissLabel =
    voice.busy || (state.status === 'failed' && state.retry) ? '取消语音输入' : '关闭语音提示';
  return (
    <div className={s.status} role={state.status === 'failed' ? 'alert' : 'status'}>
      {capped && <span>已录满 {VOICE_INPUT_SECONDS} 秒，自动停止。</span>}
      <VoiceStatusContent state={state} onRetry={voice.retry} />
      <Button size="xs" iconOnly aria-label={dismissLabel} onClick={cancel}>
        <Icon icon={Cancel01Icon} size={12} />
      </Button>
    </div>
  );
}

/** 草稿中只展示冻结的批注位置，允许保留文字、单独取消这条待办。 */
export function VoiceNoteChip({
  target,
  fps,
  remove,
}: {
  target: VoiceNoteTarget;
  fps: RationalFps;
  remove: () => void;
}) {
  const position =
    'range' in target
      ? clockTime(target.range.startTick) + '–' + clockTime(target.range.endTick)
      : clockTime(frameTick(target.frameIndex, fps));
  return (
    <div className={s.note}>
      <Icon icon={Note01Icon} size={13} />
      发送时添加{'region' in target ? '选区' : ''}批注 · {position}
      <Button size="xs" iconOnly aria-label="取消添加批注" onClick={remove}>
        <Icon icon={Cancel01Icon} size={11} />
      </Button>
    </div>
  );
}
