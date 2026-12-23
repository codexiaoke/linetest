import { useState } from 'react';
import { TICKS_PER_SECOND } from '@linetest/contracts';
import type { Recording } from '../../../shared/media/microphone';
import { bytesToBase64 } from '../../../shared/media/wav-recorder';
import type { Send, WorkView } from '../../../shared/model';
import { primitives } from '../../../shared/styles';
import { Button } from '../../../shared/ui';
import type { ChatItemViewModel } from '../review/card-responses';
import { UserRequestVoiceControls } from './UserRequestVoiceControls';
import s from './UserRequestCardView.module.css';

type RequestCard = Extract<ChatItemViewModel, { kind: 'user_request' }>;
type Assets = WorkView['work']['assets'];

const confirmCopy = {
  start: {
    title: '可以开始制作了吗？',
    approve: '开始制作',
    decline: '先不做',
    done: '已开始制作',
  },
  polish: { title: '还要继续改吗？', approve: '继续改', decline: '就这样', done: '继续修改' },
};

function requestTitle(request: RequestCard['request']) {
  switch (request.type) {
    case 'confirm':
      return confirmCopy[request.purpose].title;
    case 'pick_files':
      return '导演请你从电脑里选素材';
    case 'transcribe_consent':
      return `导演想把 ${request.assetIds.length} 个素材的音轨发到云端识别`;
    case 'record_voice':
      return '导演请你录一段口播';
    case 'form':
      return '开工前快速确认几项偏好';
  }
}

function formResult(item: RequestCard) {
  const picks = Object.values(item.resultAnswers ?? {})
    .flat()
    .filter(Boolean);
  const assetCount = item.resultAssetIds?.length ?? 0;
  const parts: string[] = [];
  if (picks.length) parts.push(picks.join(' · '));
  if (assetCount > 0) parts.push(`${assetCount} 个素材`);
  return parts.length ? `已确认：${parts.join('，')}` : '已确认';
}

function resultLabel(item: RequestCard, assets: Assets) {
  if (item.request.type === 'confirm') {
    if (item.status === 'replied') return '已用文字回复';
    if (item.status === 'superseded') return '已被取代';
    const copy = confirmCopy[item.request.purpose];
    return item.status === 'done' ? copy.done : copy.decline;
  }
  if (item.status === 'declined') return '已跳过';
  if (item.request.type === 'pick_files') return `已选 ${item.resultAssetIds?.length ?? 0} 个素材`;
  if (item.request.type === 'transcribe_consent') return '已同意发送';
  if (item.request.type === 'form') return formResult(item);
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
      init[field.id] = !field.multi && field.options[0] ? [field.options[0]] : [];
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

  async function submit(action: 'consent' | 'pick' | 'approve' | 'decline' | Recording) {
    setSubmitting(true);
    try {
      if (typeof action === 'string') {
        await send({ type: 'user_request_response', requestId, action });
      } else {
        await send({
          type: 'user_request_response',
          requestId,
          action: 'recorded',
          wavBase64: bytesToBase64(action.bytes),
        });
      }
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

  const confirm = request.type === 'confirm' ? confirmCopy[request.purpose] : undefined;
  return (
    <article className={s.card}>
      <h4>{requestTitle(request)}</h4>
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
          <UserRequestVoiceControls submit={(action) => void submit(action)} />
        ) : request.type === 'form' ? (
          <FormControls
            request={request}
            onSubmit={(answers, pickFiles) => void submitForm(answers, pickFiles)}
            onDecline={() => void submit('decline')}
          />
        ) : (
          <div className={primitives.row}>
            {confirm ? (
              <Button variant="primary" onClick={() => void submit('approve')}>
                {confirm.approve}
              </Button>
            ) : request.type === 'pick_files' ? (
              <Button variant="primary" onClick={() => void submit('pick')}>
                选择文件…
              </Button>
            ) : (
              <Button variant="primary" onClick={() => void submit('consent')}>
                同意发送
              </Button>
            )}
            <Button onClick={() => void submit('decline')}>{confirm?.decline ?? '先不了'}</Button>
          </div>
        )}
        {request.type === 'confirm' && request.purpose === 'start' && (
          <p className={s.result}>想改稿子或画面，直接在下面输入。</p>
        )}
      </fieldset>
    </article>
  );
}
