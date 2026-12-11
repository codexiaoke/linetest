import { Button, Dialog, FieldLabel, Select, TextArea, TextField } from '../../shared/ui';
import { useState } from 'react';
import {
  AGENT_PRESETS,
  BUILTIN_DIRECTOR,
  type DesktopRequest,
  type WorkbenchSnapshot,
} from '@linetest/contracts';

import type { Send } from '../../shared/model';
import { primitives as s } from '../../shared/styles';

const LABELS: Record<string, string> = {
  builtin: 'Linetest',
  codex: 'Codex ACP (codex-acp)',
  pi: 'Pi ACP (pi-acp)',
  claude: 'Claude ACP',
  opencode: 'OpenCode ACP',
  gemini: 'Gemini ACP',
};

const SHORT_LABELS: Record<string, string> = {
  builtin: 'Linetest',
  codex: 'Codex',
  pi: 'Pi',
  claude: 'Claude',
  opencode: 'OpenCode',
  gemini: 'Gemini',
};

type AgentLike = NonNullable<WorkbenchSnapshot['preferredAgent']>;

function sameAgent(a: AgentLike, b: AgentLike | null | undefined): boolean {
  return (
    Boolean(b) &&
    a.id === b?.id &&
    a.command === b.command &&
    a.args.length === b.args.length &&
    a.args.every((arg, i) => arg === b.args[i])
  );
}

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

/** 优先只列出本机探测到的已安装 ACP 适配器；未探测到时保留完整预设清单与自定义入口。 */
export function AgentChannelSelect({
  preferred,
  detected = [],
  send,
}: {
  preferred: WorkbenchSnapshot['preferredAgent'];
  detected?: WorkbenchSnapshot['detectedAgents'];
  send: Send;
}) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);

  const otherPresets = (detected.length ? detected : AGENT_PRESETS).filter(
    (agent) => agent.id !== BUILTIN_DIRECTOR.id,
  );
  const visiblePresets = [BUILTIN_DIRECTOR, ...otherPresets];
  const preset = visiblePresets.find((agent) => sameAgent(agent, preferred));
  const current = preset?.id ?? (preferred ? 'current' : 'auto');
  const firstDetected = detected[0];
  const autoLabel = firstDetected
    ? '自动探测 · ' + (SHORT_LABELS[firstDetected.id] ?? firstDetected.id)
    : '自动探测';

  return (
    <>
      <Select
        aria-label="智能体通道"
        value={current}
        disabled={saving}
        options={[
          { value: BUILTIN_DIRECTOR.id, label: LABELS[BUILTIN_DIRECTOR.id] ?? BUILTIN_DIRECTOR.id },
          { value: 'auto', label: autoLabel },
          ...otherPresets.map((agent) => ({
            value: agent.id,
            label: LABELS[agent.id] ?? agent.id,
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
            const picked = visiblePresets.find((agent) => agent.id === id);
            await send({
              type: 'set_preferred_agent',
              preferredAgent: picked
                ? { id: picked.id, command: picked.command, args: [...picked.args] }
                : null,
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
