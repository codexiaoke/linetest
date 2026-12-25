import { useLayoutEffect, useRef } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { Select } from '../../../shared/ui';
import type { Send } from '../../../shared/model';
import type { ConversationPanelState } from '../panel/useConversationPanelState';
import { namedTask } from './names';
import s from './Assistant.module.css';

type Named = NonNullable<ReturnType<typeof namedTask>>;

/** 直接点名遇到多个已配置型号时，只在原草稿内补全收件人。 */
function Recipient({ named, st }: { named: Named; st: ConversationPanelState }) {
  if (!named.choices.length)
    return (
      <span className={s.hint} role="status">
        未找到 {named.name}，请在「设置 → AI 导演」检查账号。
      </span>
    );
  if (st.selectedSkillIds.length) return null;
  if (!named.target)
    return (
      <div className={s.hint}>
        <Select
          aria-label="选择协作模型"
          value=""
          triggerLabel={'选择 ' + named.name + ' 的型号'}
          options={named.choices.map((t) => ({ label: t.label, value: t.id }))}
          onChange={(id) => {
            const target = named.choices.find((t) => t.id === id);
            if (!target) return;
            const label = target.label.split(' / ').slice(1).join(' / ') || target.label;
            const index = st.draft.toLowerCase().indexOf(named.name.toLowerCase());
            if (index < 0) return;
            const at = st.draft[index - 1] === '@' ? index - 1 : index;
            const next =
              st.draft.slice(0, at) + '@' + label + st.draft.slice(index + named.name.length);
            st.composerInputRef.current?.setDraft(next, [], { id, label, at });
          }}
        />
      </div>
    );
  if (named.directorTask)
    return (
      <div role="status" className={s.hint}>
        <span>
          {named.target.label} · {named.task}
        </span>
        <span>导演 · {named.directorTask}</span>
      </div>
    );
  if (
    st.model &&
    !st.derived.targets.some((t) => t.id !== named.target?.id && t.names.includes(named.name))
  )
    return null;
  return (
    <div className={s.hint} role="status">
      <span>发给 {named.target.label} · 仅本次文字</span>
    </div>
  );
}

function blocked(st: ConversationPanelState, named: Named) {
  if (st.selectedSkillIds.length || st.files.attachments.length || st.voiceNote)
    return '协作仅接收文字，请先移除附件、技能或语音位置。';
  if (!named.task) return '请写下交给这个模型的任务。';
  if (named.task.length > 64000 || (named.directorTask?.length ?? 0) > 64000)
    return '每项任务最多 64,000 字。';
  if (named.directorTask && (st.busy ? !st.canQueue : !st.canSend))
    return '导演暂时无法接收任务，请稍后再发送。';
  if (!named.target) return named.choices.length ? '请先选择具体型号。' : '请按 @ 选择可用模型。';
}

/** 只有用户主动发送才能启动协作，选模型、编辑草稿和排队回放都不派发请求。 */
export function useAssistantComposer(
  snapshot: WorkbenchSnapshot,
  send: Send,
  st: ConversationPanelState,
) {
  const { activeConversationId: conversationId, assistantTasks } = snapshot.session;
  const { workId } = st;
  const named = namedTask(st.draft, st.derived.targets, st.model);
  const disclose =
    !!named?.target?.id.startsWith('builtin:') && !snapshot.builtinDisclosureAccepted;
  const pending = useRef<symbol | null>(null);
  useLayoutEffect(
    () => () => {
      pending.current = null;
    },
    [conversationId, workId, assistantTasks?.length],
  );
  async function launch(target: string, { task, directorTask }: Named) {
    if (!workId) return;
    const current = Symbol();
    pending.current = current;
    st.scroll.scrollToBottom('auto');
    st.files.setComposerNotice(null);
    st.composerInputRef.current?.clear();
    const sent = await send({
      type: 'start_assistant',
      workId,
      conversationId,
      target,
      task,
      ...(directorTask && { directorTask }),
    });
    // 已接收的回合自有状态行。只在宿主拒收且用户未开始下一句时恢复草稿。
    if (pending.current !== current) return;
    pending.current = null;
    const input = st.composerInputRef.current;
    if (!sent && input?.isEmpty()) input.setDraft(st.draft, [], st.model);
  }
  function submit() {
    if (!named) return false;
    if (st.voice.busy || disclose) return true;
    const note = blocked(st, named);
    if (note) st.files.setComposerNotice(note);
    else if (pending.current || assistantTasks?.some((t) => t.status === 'running'))
      st.files.setComposerNotice('本对话已有协作任务，请等它完成或先停止。');
    else if (named.target) void launch(named.target.id, named);
    return true;
  }
  return { active: !!named, disclose, submit, hint: named && <Recipient named={named} st={st} /> };
}
