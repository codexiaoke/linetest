import { BuiltinDirectorSettings } from './BuiltinDirectorSettings';
import { useEffect, useState } from 'react';
import {
  AGENT_PRESETS,
  BUILTIN_DIRECTOR,
  type BuiltinProviderCatalog,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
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
  builtin: 'Linetest',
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

type AvailabilityLike = WorkbenchSnapshot['agentAvailability'][number];

function availabilityHint(item: AvailabilityLike | undefined, installed: boolean): string {
  if (!item) return installed ? '已安装' : '预设';
  if (item.id === 'builtin')
    return item.status === 'missing_key'
      ? '未配置模型 Key'
      : item.status === 'missing_bundle'
        ? '随包文件缺失'
        : '已就绪';
  if (item.preparing) return '正在准备适配器…';
  if (item.status === 'ready') {
    switch (item.adapterSource) {
      case 'bundled':
        return '已就绪 · 内置适配';
      case 'managed':
        return '已就绪 · 托管适配';
      case 'native':
        return '已就绪 · 原生支持';
      default:
        return '已安装';
    }
  }
  if (item.status === 'needs_adapter') return '已装 CLI · 待准备适配器';
  return `未检测到 ${item.cliCommand} CLI`;
}

/** 面向 C 端创作者的 AI 导演设置：直接点选本机 AI 与协作方式，自定义命令收入高级选项。 */
export function AgentSettingsView({ snapshot, send }: { snapshot: WorkbenchSnapshot; send: Send }) {
  const [catalog, setCatalog] = useState<BuiltinProviderCatalog | null>();
  useEffect(() => {
    let active = true;
    const request = window.linetest.readBuiltinProviderCatalog?.() ?? Promise.resolve(null);
    void request.then(
      (value) => {
        if (active) setCatalog(value);
      },
      () => {
        if (active) setCatalog(null);
      },
    );
    return () => {
      active = false;
    };
  }, []);
  const [saving, setSaving] = useState(false);
  const [editingCustom, setEditingCustom] = useState(false);
  const { connection } = snapshot.session;
  const preferred = snapshot.preferredAgent;
  const detected = snapshot.detectedAgents ?? [];
  const availability = snapshot.agentAvailability ?? [];
  const availabilityById = new Map(availability.map((item) => [item.id, item]));
  const otherAvailability = availability.filter((item) => item.id !== BUILTIN_DIRECTOR.id);
  const otherAgents =
    otherAvailability.length > 0
      ? [
          ...otherAvailability.filter((item) => item.status === 'ready'),
          ...otherAvailability.filter((item) => item.status === 'needs_adapter'),
          ...otherAvailability.filter((item) => item.status === 'missing_cli'),
        ].map((item) => item.agent)
      : detected.length > 0
        ? detected.filter((agent) => agent.id !== BUILTIN_DIRECTOR.id)
        : AGENT_PRESETS;
  const builtinAgent = availabilityById.get(BUILTIN_DIRECTOR.id)?.agent ?? BUILTIN_DIRECTOR;
  const visibleAgents = [builtinAgent, ...otherAgents];
  const preparableAdapters = availability.filter(
    (item) => item.status === 'needs_adapter' && item.canPrepareAdapter,
  );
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

  async function prepareAdapter(agentId: string) {
    if (saving) return;
    setSaving(true);
    try {
      await send({ type: 'prepare_agent_adapter', agentId });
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
          {[builtinAgent].map((agent) => {
            const selected = sameAgent(agent, preferred);
            const info = availabilityById.get(agent.id);
            const name = AGENT_NAMES[agent.id] ?? agent.id;
            return (
              <button
                key={agent.id}
                type="button"
                role="radio"
                aria-checked={selected}
                data-status={info?.status}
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
                  <small>{availabilityHint(info, false)}</small>
                </span>
                {selected && (
                  <span className={s.agentTileCheck} aria-hidden="true">
                    <Icon icon={CheckmarkCircle02Icon} size={16} />
                  </span>
                )}
              </button>
            );
          })}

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

          {otherAgents.map((agent) => {
            const selected = sameAgent(agent, preferred);
            const installed = detected.some((item) => item.id === agent.id);
            const info = availabilityById.get(agent.id);
            const name = AGENT_NAMES[agent.id] ?? agent.id;
            return (
              <button
                key={agent.id}
                type="button"
                role="radio"
                aria-checked={selected}
                data-status={info?.status}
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
                  <small>{availabilityHint(info, installed)}</small>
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

        {preparableAdapters.length > 0 && (
          <div className={s.adapterPrepareList}>
            {preparableAdapters.map((item) => {
              const name = AGENT_NAMES[item.id] ?? item.id;
              return (
                <div key={item.id} className={s.adapterPrepareRow}>
                  <div className={s.adapterPrepareCopy}>
                    <strong>已检测到本机 {item.cliCommand} CLI</strong>
                    <small>
                      {item.prepareError
                        ? item.prepareError
                        : `点击在应用私有目录准备 ${name} ACP 适配器，不修改全局环境。`}
                    </small>
                  </div>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={saving || item.preparing}
                    onClick={() => void prepareAdapter(item.id)}
                  >
                    {item.preparing ? '准备中…' : `准备 ${name} 适配器`}
                  </Button>
                </div>
              );
            })}
          </div>
        )}

        {connection.status === 'failed' && (
          <p className={s.settingsAlert} role="alert">
            {connection.message}
          </p>
        )}
      </section>

      {catalog ? (
        <BuiltinDirectorSettings saved={snapshot.builtinDirector} send={send} catalog={catalog} />
      ) : (
        <section className={s.settingsCard} aria-label="Linetest 配置">
          <strong>Linetest</strong>
          <small>
            {catalog === undefined
              ? '正在读取模型目录…'
              : '模型目录缺失或损坏，请重新安装 Linetest。'}
          </small>
        </section>
      )}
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
