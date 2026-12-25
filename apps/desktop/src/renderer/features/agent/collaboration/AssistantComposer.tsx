import { useMemo, useState, useLayoutEffect, useRef } from 'react';
import type { WorkbenchSnapshot } from '@linetest/contracts';
import { Button, Dialog, FieldLabel, Select, TextArea } from '../../../shared/ui';
import type { Send } from '../../../shared/model';
import type { ConversationPanelState } from '../panel/useConversationPanelState';
import { BUILTIN_DISCLOSURE } from '../settings/BuiltinDirectorSettings';
import { namedTask, taskTargets, type TaskTarget } from './names';
import s from './Assistant.module.css';

interface Picker {
  task: string;
  name?: string;
  targets: TaskTarget[];
  fromDraft: boolean;
}

function AssistantPicker({
  initial,
  accepted,
  send,
  start,
  close,
}: {
  initial: Picker;
  accepted: boolean;
  send: Send;
  start: (target: string, task: string) => void;
  close: () => void;
}) {
  const [task, setTask] = useState(initial.task);
  const [target, setTarget] = useState(
    initial.targets.length === 1 ? (initial.targets[0]?.id ?? '') : '',
  );
  const disclose = target.startsWith('builtin:') && !accepted;
  return (
    <Dialog title="启动智能体" close={close}>
      <div className={s.picker}>
        {initial.targets.length === 0 ? (
          <p role="status">
            未找到可用的{initial.name ?? '智能体'}。请在「设置 → AI 导演」检查模型和账号。
          </p>
        ) : (
          <>
            <FieldLabel>
              本次使用
              <Select
                aria-label="协作模型"
                value={target}
                {...(!target && { triggerLabel: '选择智能体' })}
                onChange={setTarget}
                options={initial.targets.map((t) => ({ value: t.id, label: t.label }))}
              />
            </FieldLabel>
            <FieldLabel>
              交给它的任务
              <TextArea
                aria-label="协作任务"
                value={task}
                rows={5}
                maxLength={64000}
                onChange={(e) => setTask(e.target.value)}
                placeholder="例如，写一段 30 秒的开场旁白，主题是……"
              />
            </FieldLabel>
            <small>只发送上面的文字。当前导演继续工作，结果会回到这条对话。</small>
            {disclose && <small>{BUILTIN_DISCLOSURE}</small>}
            <div className={s.actions}>
              <Button onClick={close}>取消</Button>
              <Button
                variant="primary"
                disabled={!target || !task.trim() || task.length > 64000}
                onClick={async () => {
                  if (disclose && !(await send({ type: 'accept_builtin_disclosure' }))) return;
                  start(target, task.trim());
                }}
              >
                {disclose ? '同意并启动' : '启动智能体'}
              </Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

function useTaskLaunch(snapshot: WorkbenchSnapshot, send: Send, st: ConversationPanelState) {
  const [picker, setPicker] = useState<Picker>();
  const { activeConversationId: conversationId, assistantTasks } = snapshot.session;
  const workId = st.workId;
  const pending = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    setPicker(undefined);
    return () => {
      pending.current = null;
    };
  }, [conversationId, workId]);
  const running = assistantTasks?.some((t) => t.status === 'running');
  function canStart() {
    if (!pending.current && !running) return true;
    st.files.setComposerNotice('本对话已有协作任务。请等它完成，或先点「停止协作」。');
    return false;
  }
  async function launch(target: string, task: string, fromDraft: boolean) {
    if (!workId || !canStart()) return;
    const current = Symbol();
    pending.current = current;
    setPicker(undefined);
    st.scroll.scrollToBottom('auto');
    st.files.setComposerNotice(null);
    if (fromDraft) {
      st.composerInputRef.current?.clear();
      st.setCommandTrigger(null);
    }
    const sent = await send({ type: 'start_assistant', workId, conversationId, target, task });
    // IPC 拒收时只恢复原对话的空草稿，防止覆盖用户刚写的下一句。
    if (current !== pending.current) return;
    pending.current = null;
    if (sent) return;
    if (picker) setPicker({ ...picker, task });
    if (fromDraft && st.composerInputRef.current?.isEmpty())
      st.composerInputRef.current.setDraft(st.draft, []);
  }
  return { picker, setPicker, launch, canStart };
}

/** 仅拦截用户按下发送键时的明确点名。自动续写、快捷建议、引导和模型回复不走这条入口。 */
export function useAssistantComposer(
  snapshot: WorkbenchSnapshot,
  send: Send,
  st: ConversationPanelState,
) {
  const { agentConfigs, detectedAgents, builtinDirector, builtinProviders } = snapshot;
  const targets = useMemo(
    () => taskTargets({ agentConfigs, detectedAgents, builtinDirector, builtinProviders }),
    [agentConfigs, detectedAgents, builtinDirector, builtinProviders],
  );
  const named = namedTask(st.draft, targets);
  const { picker, setPicker, launch, canStart } = useTaskLaunch(snapshot, send, st);
  function open() {
    st.setPlusOpen(false);
    st.setCommandTrigger(null);
    if (canStart()) setPicker({ task: '', targets, fromDraft: false });
  }
  function submit() {
    if (!named) return false;
    if (st.voice.busy || !canStart()) return true;
    if (named.task.length > 64000) {
      st.files.setComposerNotice('协作任务最多 64,000 字，请缩短后再发送。');
      return true;
    }
    if (st.selectedSkillIds.length || st.files.attachments.length || st.voiceNote) {
      st.files.setComposerNotice(
        '协作任务只发送文字，请移除附件、技能或语音位置，或从添加菜单单独启动。',
      );
      return true;
    }
    const target = named.target;
    if (!target || (target.id.startsWith('builtin:') && !snapshot.builtinDisclosureAccepted)) {
      setPicker({ task: named.task, targets: named.choices, name: named.name, fromDraft: true });
    } else void launch(target.id, named.task, true);
    return true;
  }
  const hint = named && (
    <div className={s.hint} role="status">
      {named.target
        ? '本次交给 ' + named.target.label + ' · 只发送任务文字'
        : named.choices.length
          ? '请在发送时选择具体的 ' + named.name + ' 模型'
          : '未找到可用的 ' + named.name + '，本次不会发送'}
    </div>
  );
  const dialog = picker && (
    <AssistantPicker
      initial={picker}
      send={send}
      accepted={!!snapshot.builtinDisclosureAccepted}
      close={() => setPicker(undefined)}
      start={(target, task) => void launch(target, task, picker.fromDraft)}
    />
  );
  return { hint, open, submit, dialog };
}
