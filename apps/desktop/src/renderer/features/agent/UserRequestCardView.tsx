import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { TICKS_PER_SECOND } from '@linetest/contracts';
import { recordMicrophone, type Recording } from '../../shared/media/microphone';
import { bytesToBase64 } from '../../shared/media/wav-recorder';
import type { Send, WorkView } from '../../shared/model';
import { primitives } from '../../shared/styles';
import { Button } from '../../shared/ui';
import type { ChatItemViewModel } from './card-responses';
import s from './UserRequestCardView.module.css';

type RequestCard = Extract<ChatItemViewModel, { kind: 'user_request' }>;
type Assets = WorkView['work']['assets'];
type RecorderState =
  | { status: 'idle' | 'requesting' }
  | { status: 'recording'; stop: () => void }
  | { status: 'review'; recording: Recording };

function VoiceControls({ submit }: { submit: (action: 'decline' | Recording) => void }) {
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

function resultLabel(item: RequestCard, assets: Assets) {
  if (item.status === 'declined') return '已跳过';
  if (item.request.type === 'pick_files') return `已选 ${item.resultAssetIds?.length ?? 0} 个素材`;
  if (item.request.type === 'transcribe_consent') return '已同意发送';
  if (item.request.type === 'form') {
    const picks = Object.values(item.resultAnswers ?? {})
      .flat()
      .filter(Boolean);
    const assetCount = item.resultAssetIds?.length ?? 0;
    const parts: string[] = [];
    if (picks.length) parts.push(picks.join(' · '));
    if (assetCount > 0) parts.push(`${assetCount} 个素材`);
    return parts.length ? `已确认：${parts.join('，')}` : '已确认';
  }
  const ticks = assets.find((a) => a.id === item.resultAssetIds?.[0])?.durationTicks;
  return ticks ? `已录好 ${(ticks / TICKS_PER_SECOND).toFixed(1)} 秒` : '已录好';
}

function FormControls({
  request,
  onSubmit,
  onDecline,
}: {
  request: Extract<RequestCard['request'], { type: 'form' }>;
  onSubmit: (answers: Record<string, string[]>, pickFiles: boolean) => void;
  onDecline: () => void;
}) {
  const [answers, setAnswers] = useState<Record<string, string[]>>(() => {
    const init: Record<string, string[]> = {};
    for (const field of request.fields) {
      if (!field.multi && field.options[0]) {
        init[field.id] = [field.options[0]];
      } else {
        init[field.id] = [];
      }
    }
    return init;
  });

  const toggle = (fieldId: string, option: string, multi: boolean) => {
    setAnswers((prev) => {
      const current = prev[fieldId] ?? [];
      if (!multi) return { ...prev, [fieldId]: [option] };
      const next = current.includes(option)
        ? current.filter((v) => v !== option)
        : [...current, option];
      return { ...prev, [fieldId]: next };
    });
  };

  return (
    <div className={s.formBody}>
      {request.fields.map((field) => {
        const selected = answers[field.id] ?? [];
        return (
          <div key={field.id} className={s.formField}>
            <span className={s.formLabel}>
              {field.label}
              {field.multi && <small className={s.formHint}>可多选</small>}
            </span>
            <div className={s.formOptions} role="group" aria-label={field.label}>
              {field.options.map((opt) => {
                const active = selected.includes(opt);
                return (
                  <button
                    key={opt}
                    type="button"
                    className={s.formOption}
                    aria-pressed={active}
                    data-active={active || undefined}
                    onClick={() => toggle(field.id, opt, Boolean(field.multi))}
                  >
                    {opt}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
      <div className={primitives.row}>
        {request.accept?.length ? (
          <>
            <Button variant="primary" onClick={() => onSubmit(answers, true)}>
              选素材并开始…
            </Button>
            <Button onClick={() => onSubmit(answers, false)}>直接开始</Button>
          </>
        ) : (
          <Button variant="primary" onClick={() => onSubmit(answers, false)}>
            确认并开始
          </Button>
        )}
        <Button onClick={onDecline}>先不了</Button>
      </div>
    </div>
  );
}

/** 请求内容和处理结果由会话快照决定。云端发送名单只展示作品中的文件名。 */
export function UserRequestCardView({
  item,
  assets,
  send,
}: {
  item: RequestCard;
  assets: Assets;
  send: Send;
}) {
  const [submitting, setSubmitting] = useState(false);
  const { request, requestId } = item;
  if (item.status !== 'pending') return <p className={s.result}>{resultLabel(item, assets)}</p>;

  async function submit(action: 'consent' | 'pick' | 'decline' | Recording) {
    setSubmitting(true);
    try {
      if (typeof action === 'string')
        await send({ type: 'user_request_response', requestId, action });
      else
        await send({
          type: 'user_request_response',
          requestId,
          action: 'recorded',
          wavBase64: bytesToBase64(action.bytes),
        });
    } finally {
      setSubmitting(false);
    }
  }

  async function submitForm(answers: Record<string, string[]>, pickFiles: boolean) {
    setSubmitting(true);
    try {
      await send({
        type: 'user_request_response',
        requestId,
        action: 'submit_form',
        answers,
        ...(pickFiles ? { pickFiles: true } : {}),
      });
    } finally {
      setSubmitting(false);
    }
  }

  const titles = {
    pick_files: '导演请你从电脑里选素材',
    transcribe_consent:
      request.type === 'transcribe_consent' &&
      `导演想把 ${request.assetIds.length} 个素材的音轨发到云端识别`,
    record_voice: '导演请你录一段口播',
    form: '开工前快速确认几项偏好',
  };
  return (
    <article className={s.card}>
      <h4>{titles[request.type]}</h4>
      <p>{item.reason}</p>
      {request.type === 'transcribe_consent' && (
        <>
          <ul className={s.files}>
            {request.assetIds.map((id) => (
              <li key={id}>
                {assets
                  .find((a) => a.id === id)
                  ?.location.path.split(/[\\/]/)
                  .at(-1) || '素材已移除'}
              </li>
            ))}
          </ul>
          <p>音轨会发送到你在「设置 → 语音识别」里配置的云端服务，画面不会上传。</p>
        </>
      )}
      {request.type === 'record_voice' && request.script && (
        <p className={s.script}>{request.script}</p>
      )}
      <fieldset disabled={submitting}>
        {request.type === 'record_voice' ? (
          <VoiceControls submit={(action) => void submit(action)} />
        ) : request.type === 'form' ? (
          <FormControls
            request={request}
            onSubmit={(answers, pickFiles) => void submitForm(answers, pickFiles)}
            onDecline={() => void submit('decline')}
          />
        ) : (
          <div className={primitives.row}>
            {request.type === 'pick_files' ? (
              <Button variant="primary" onClick={() => void submit('pick')}>
                选择文件…
              </Button>
            ) : (
              <Button variant="primary" onClick={() => void submit('consent')}>
                同意发送
              </Button>
            )}
            <Button onClick={() => void submit('decline')}>先不了</Button>
          </div>
        )}
      </fieldset>
    </article>
  );
}
