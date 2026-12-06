import { Button, Dialog, FieldLabel, Select, TextArea, TextField } from '../../shared/ui';
import { useState } from 'react';
import { AGENT_PRESETS, type DesktopRequest, type WorkbenchSnapshot } from '@linetest/contracts';

import type { Send } from '../../shared/model';
import { primitives as s } from '../../shared/styles';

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
      <Select
        aria-label="智能体通道"
        value={current}
        disabled={saving}
        options={[
          { value: 'auto', label: '自动探测' },
          ...AGENT_PRESETS.map((agent) => ({
            value: agent.id,
            label: labels[agent.id] ?? agent.id,
          })),
          ...(current === 'current'
            ? [{ value: 'current', label: preferred?.id + '（自定义）' }]
            : []),
          { value: 'custom', label: '自定义命令…' },
        ]}
        onChange={async (id) => {
          if (id === 'custom') {
            setEditing(true);
            return;
          }
          if (id === current) return;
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
      />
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
            <FieldLabel>
              智能体标识
              <TextField name="id" defaultValue={preferred?.id} required pattern=".*\S.*" />
            </FieldLabel>
            <FieldLabel>
              启动命令
              <TextField
                name="command"
                defaultValue={preferred?.command}
                required
                pattern=".*\S.*"
              />
            </FieldLabel>
            <FieldLabel>
              启动参数（每行一个）
              <TextArea name="args" defaultValue={preferred?.args.join('\n')} />
            </FieldLabel>
            <Button type="submit" variant="primary" disabled={saving}>
              保存
            </Button>
          </form>
        </Dialog>
      )}
    </>
  );
}
