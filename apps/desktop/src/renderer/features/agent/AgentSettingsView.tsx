import { useState } from 'react';
import { AGENT_PRESETS, type WorkbenchSnapshot } from '@linetest/contracts';
import { CheckmarkCircle02Icon } from '@hugeicons/core-free-icons';
import {
  Badge,
  Button,
  Dialog,
  Disclosure,
  FieldLabel,
  Icon,
  TextArea,
  TextField,
} from '../../shared/ui';
import type { Send } from '../../shared/model';
import { primitives as p } from '../../shared/styles';
import { customAgentRequest } from './AgentChannelSelect';
import { PERMISSION_OPTIONS } from './AgentPermissionPicker';
import { ProviderGlyph } from './ProviderGlyph';
import s from './AgentPanel.module.css';

const AGENT_NAMES: Record<string, string> = {
  codex: 'Codex',
  claude: 'Claude',
  gemini: 'Gemini',
  opencode: 'OpenCode',
  pi: 'Pi',
};

const CONNECTION_LABELS = {
  disconnected: '未连接',
  connecting: '连接中',
  ready: '已连接',
  failed: '连接失败',
} as const;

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

/** 面向 C 端创作者的 AI 导演设置：直接点选本机 AI 与协作方式，自定义命令收入高级选项。 */
export function AgentSettingsView({ snapshot, send }: { snapshot: WorkbenchSnapshot; send: Send }) {
  const [saving, setSaving] = useState(false);
  const [editingCustom, setEditingCustom] = useState(false);
  const { connection } = snapshot.session;
  const preferred = snapshot.preferredAgent;
  const detected = snapshot.detectedAgents ?? [];
  const visibleAgents = detected.length > 0 ? detected : AGENT_PRESETS;
  const matchedPreset = visibleAgents.find((agent) => sameAgent(agent, preferred));
  const isCustom = Boolean(preferred && !matchedPreset);
  const firstDetected = detected[0];

  const activeName =
    connection.status === 'ready' && connection.agentId
      ? (AGENT_NAMES[connection.agentId] ?? connection.agentId)
      : undefined;

  async function selectAgent(next: AgentLike | null) {
    if (saving) return;
    setSaving(true);
    try {
      await send({
        type: 'set_preferred_agent',
        preferredAgent: next ? { id: next.id, command: next.command, args: [...next.args] } : null,
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={s.settingsStack}>
      <section className={s.settingsCard} aria-label="AI 助手">
        <div className={s.settingsRow}>
          <div className={s.settingsCopy}>
            <strong>AI 助手</strong>
          </div>
          <span className={s.statusPill} data-status={connection.status}>
            <i aria-hidden="true" />
            {activeName
              ? `${CONNECTION_LABELS[connection.status]} · ${activeName}`
              : CONNECTION_LABELS[connection.status]}
          </span>
        </div>

        <div className={s.agentGrid} role="radiogroup" aria-label="选择 AI 助手">
          <button
            type="button"
            role="radio"
            aria-checked={!preferred}
            disabled={saving}
            className={s.agentTile}
            onClick={() => void selectAgent(null)}
          >
            <span className={s.agentTileIcon}>
              <ProviderGlyph id="auto" size={16} />
            </span>
            <span className={s.agentTileBody}>
              <strong>自动选择</strong>
              <small>
                {firstDetected
                  ? `当前可用 ${AGENT_NAMES[firstDetected.id] ?? firstDetected.id}`
                  : '自动识别本机 AI'}
              </small>
            </span>
            {!preferred && (
              <span className={s.agentTileCheck} aria-hidden="true">
                <Icon icon={CheckmarkCircle02Icon} size={16} />
              </span>
            )}
          </button>

          {visibleAgents.map((agent) => {
            const selected = sameAgent(agent, preferred);
            const installed = detected.some((item) => item.id === agent.id);
            const name = AGENT_NAMES[agent.id] ?? agent.id;
            return (
              <button
                key={agent.id}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={saving}
                className={s.agentTile}
                onClick={() =>
                  void selectAgent({ id: agent.id, command: agent.command, args: [...agent.args] })
                }
              >
                <span className={s.agentTileIcon}>
                  <ProviderGlyph id={agent.id} size={16} />
                </span>
                <span className={s.agentTileBody}>
                  <strong>{name}</strong>
                  <small>{installed ? '已安装' : '预设'}</small>
                </span>
                {selected && (
                  <span className={s.agentTileCheck} aria-hidden="true">
                    <Icon icon={CheckmarkCircle02Icon} size={16} />
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {connection.status === 'failed' && (
          <p className={s.settingsAlert} role="alert">
            {connection.message}
          </p>
        )}
      </section>

      <section className={s.settingsCard} aria-label="协作方式">
        <div className={s.settingsCopy}>
          <strong>协作方式</strong>
        </div>
        <div className={s.permissionGrid} role="radiogroup" aria-label="默认协作方式">
          {PERMISSION_OPTIONS.map((opt) => {
            const active = snapshot.agentPermissionMode === opt.mode;
            return (
              <button
                key={opt.mode}
                type="button"
                role="radio"
                aria-checked={active}
                className={s.permissionTile}
                onClick={() => {
                  if (!active) void send({ type: 'set_agent_permission_mode', mode: opt.mode });
                }}
              >
                <span className={s.permissionHead}>
                  <Icon icon={opt.icon} size={15} />
                  <strong>{opt.title}</strong>
                  {active && (
                    <span className={s.agentTileCheck} aria-hidden="true">
                      <Icon icon={CheckmarkCircle02Icon} size={15} />
                    </span>
                  )}
                </span>
                <small>{opt.description}</small>
              </button>
            );
          })}
        </div>
      </section>

      <div className={s.advancedCard}>
        <Disclosure title="高级选项">
          <div className={s.advancedBody}>
            <div className={s.settingsRow}>
              <div className={s.settingsCopy}>
                <strong>自定义启动命令</strong>
                {isCustom && preferred && (
                  <small>
                    当前：{preferred.id}（{preferred.command}）
                  </small>
                )}
              </div>
              <div className={s.advancedActions}>
                {isCustom && <Badge tone="accent">已自定义</Badge>}
                <Button
                  size="sm"
                  variant="subtle"
                  disabled={saving}
                  onClick={() => setEditingCustom(true)}
                >
                  配置命令…
                </Button>
              </div>
            </div>
          </div>
        </Disclosure>
      </div>

      {editingCustom && (
        <Dialog title="自定义 AI 启动命令" close={() => setEditingCustom(false)}>
          <form
            className={p.form}
            onSubmit={async (event) => {
              event.preventDefault();
              if (saving) return;
              const request = customAgentRequest(new FormData(event.currentTarget));
              setSaving(true);
              try {
                if (await send(request)) setEditingCustom(false);
              } finally {
                setSaving(false);
              }
            }}
          >
            <FieldLabel>
              名称标识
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
              启动参数（每行一个，可选）
              <TextArea name="args" defaultValue={preferred?.args.join('\n')} />
            </FieldLabel>
            <Button type="submit" variant="primary" disabled={saving}>
              保存
            </Button>
          </form>
        </Dialog>
      )}
    </div>
  );
}
