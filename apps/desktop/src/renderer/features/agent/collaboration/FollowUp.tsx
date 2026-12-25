import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp02Icon, StopIcon } from '@hugeicons/core-free-icons';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { Button, Icon, TextArea } from '../../../shared/ui';
import { draftKey, saveDraft, takeDraft } from '../panel/extras/draft-memory';
import { SubagentAvatar } from './SubagentVisuals';
import type { Thread, Turn } from './threads';
import s from './AssistantThread.module.css';

export interface FollowUpProps {
  thread: Thread;
  snapshot: WorkbenchSnapshot;
  send: Send;
  stop: (turn: Turn) => void;
}

/** 独立追问框只锁定当前子线程，不阻断其他并行子智能体，也不改写主导演草稿。 */
export function FollowUp({
  thread,
  snapshot,
  send,
  stop,
  bottom,
}: FollowUpProps & { bottom: () => void }) {
  const { latest } = thread;
  const { activeConversationId: conversationId } = snapshot.session;
  const workId = snapshot.view.status === 'empty' ? undefined : snapshot.view.work.metadata.id;
  const key = draftKey(workId, 'assistant:' + thread.id);
  const [text, setText] = useState('');
  const [failure, setFailure] = useState(false);
  const draft = useRef('');
  const pending = useRef(false);
  const live = latest.status === 'running';

  useLayoutEffect(() => {
    draft.current = takeDraft(key)?.text ?? '';
    setText(draft.current);
    return () =>
      saveDraft(key, {
        text: draft.current,
        skills: [],
        attachments: [],
        voiceNote: undefined,
        voiceDraft: false,
      });
  }, [key]);
  useLayoutEffect(() => {
    pending.current = false;
  }, [latest.id]);

  if (!latest.target || !latest.threadId)
    return <p className={s.notice}>旧记录仅供查看，无法继续追问。</p>;

  async function submit() {
    const task = text.trim();
    if (!task || live || pending.current || !conversationId || !workId) return;
    pending.current = true;
    setFailure(false);
    draft.current = '';
    setText('');
    bottom();
    const sent = await send({
      type: 'continue_assistant',
      workId,
      conversationId,
      previousId: latest.id,
      task,
    });
    if (!pending.current) return;
    pending.current = false;
    if (!sent) {
      setFailure(true);
      if (!draft.current) {
        draft.current = text;
        setText(text);
      }
    }
  }

  return (
    <div className={s.dock}>
      {failure && (
        <div className={s.notice} role="alert">
          追问未发送，请检查原模型是否可用。
        </div>
      )}
      <TextArea
        autoFocus
        className={s.input}
        rows={2}
        maxLength={64000}
        aria-label="子智能体追问"
        placeholder={live ? '正在工作，可点击停止…' : '向该子智能体继续追问…'}
        value={text}
        onChange={(e) => {
          draft.current = e.target.value;
          setText(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229)
            return;
          e.preventDefault();
          void submit();
        }}
      />
      <div className={s.footer}>
        <SubagentAvatar turn={latest} showDot={false} />
        <span className={s.model} title={latest.label}>
          {latest.label}
        </span>
        {live ? (
          <Button
            iconOnly
            className={s.send}
            variant="primary"
            aria-label="停止子智能体"
            onClick={() => stop(latest)}
          >
            <Icon icon={StopIcon} size={15} />
          </Button>
        ) : (
          <Button
            iconOnly
            className={s.send}
            variant="primary"
            aria-label="发送追问"
            disabled={!text.trim()}
            onClick={() => void submit()}
          >
            <Icon icon={ArrowUp02Icon} size={16} />
          </Button>
        )}
      </div>
    </div>
  );
}
