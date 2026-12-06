import { useState } from 'react';
import { AGENT_PRESETS, type DesktopRequest, type WorkbenchSnapshot } from '@linetest/contracts';
import { Dialog } from '../../shared/ui';
import type { Send } from '../../shared/model/workbench-view';
import s from '../../shared/styles/primitives.module.css';

const labels: Record<string, string> = {
  codex: 'Codex ACP (codex-acp)',
  pi: 'Pi ACP (pi-acp)',
  claude: 'Claude ACP',
  opencode: 'OpenCode ACP',
  gemini: 'Gemini ACP',
};
/** 参数每行一个，含空格的路径整体传递给启动器。 */
export function customAgentRequest(fields: FormData): DesktopRequest {
  const args = String(fields.get('args') ?? '');
  return {
    type: 'set_preferred_agent',
    preferredAgent: {
      id: String(fields.get('id') ?? '').trim(),
      command: String(fields.get('command') ?? '').trim(),
      args: args ? args.split(/\r?\n/) : [],
    },
  };
}

/** 选中项来自已持久化的宿主快照；仅在打开自定义命令对话框时保留表单草稿。 */
export function AgentChannelSelect({
  preferred,
  send,
}: {
  preferred: WorkbenchSnapshot['preferredAgent'];
  send: Send;
}) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const preset = AGENT_PRESETS.find(
    (agent) =>
      agent.id === preferred?.id &&
      agent.command === preferred.command &&
      agent.args.length === preferred.args.length &&
      agent.args.every((arg, i) => arg === preferred.args[i]),
  );
  const current = preset?.id ?? (preferred ? 'current' : 'auto');
  return (
    <>
      <select
        aria-label="智能体通道"
        title="智能体通道"
        value={current}
        disabled={saving}
        onChange={async (event) => {
          const id = event.target.value;
          if (id === 'custom') {
            setEditing(true);
            return;
          }
          setSaving(true);
          try {
            await send({
              type: 'set_preferred_agent',
              preferredAgent: AGENT_PRESETS.find((agent) => agent.id === id) ?? null,
            });
          } finally {
            setSaving(false);
          }
        }}
      >
        <option value="auto">自动探测</option>
        {AGENT_PRESETS.map((agent) => (
          <option key={agent.id} value={agent.id}>
            {labels[agent.id]}
          </option>
        ))}
        {current === 'current' && <option value="current">{preferred?.id}（自定义）</option>}
        <option value="custom">自定义命令…</option>
      </select>
      {editing && (
        <Dialog title="自定义智能体命令" close={() => setEditing(false)}>
          <form
            className={s.form}
            onSubmit={async (event) => {
              event.preventDefault();
              if (saving) return;
              const request = customAgentRequest(new FormData(event.currentTarget));
              setSaving(true);
              try {
                if (await send(request)) setEditing(false);
              } finally {
                setSaving(false);
              }
            }}
          >
            <label>
              智能体标识
              <input name="id" defaultValue={preferred?.id} required pattern=".*\S.*" />
            </label>
            <label>
              启动命令
              <input name="command" defaultValue={preferred?.command} required pattern=".*\S.*" />
            </label>
            <label>
              启动参数（每行一个）
              <textarea name="args" defaultValue={preferred?.args.join('\n')} />
            </label>
            <button className={s.primary} disabled={saving}>
              保存
            </button>
          </form>
        </Dialog>
      )}
    </>
  );
}
