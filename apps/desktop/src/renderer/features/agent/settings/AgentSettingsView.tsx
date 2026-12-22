import { useEffect, useState } from 'react';
import {
  BUILTIN_DIRECTOR,
  type BuiltinProviderCatalog,
  type WorkbenchSnapshot,
} from '@linetest/contracts';
import { CheckmarkCircle02Icon } from '@hugeicons/core-free-icons';
import { userError, type Send } from '../../../shared/model';
import { Badge, Button, Icon } from '../../../shared/ui';
import {
  CONNECTION_LABELS,
  CUSTOM_AGENT_ID,
  deriveSettingsMeta,
  toMutableAgent,
  type AgentLike,
} from './agent-settings-helpers';
import {
  APPROVAL_STATUS,
  PERMISSION_OPTIONS,
  visiblePermissionMode,
} from './AgentPermissionPicker';
import { BuiltinDirectorSettings, WebResearchSettings } from './BuiltinDirectorSettings';
import { ExternalAgentsSection } from './ExternalAgentsSection';
import { ProviderGlyph } from './ProviderGlyph';
import a from './AgentSettings.module.css';
import d from './AgentSettingsDetail.module.css';

function useProviderCatalog() {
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
  return catalog;
}

function CollaborationSection({
  mode,
  send,
}: {
  mode: WorkbenchSnapshot['agentPermissionMode'];
  send: Send;
}) {
  return (
    <section className={a.collabCard} aria-label="协作方式">
      <div className={a.collabHead}>
        <strong>协作方式</strong>
        <small>
          {mode === 'approval_required'
            ? `当前为${APPROVAL_STATUS.title}。${APPROVAL_STATUS.description}`
            : '决定 AI 导演提议的剪辑与画面修改如何生效'}
        </small>
      </div>
      <div className={a.permissionGrid} role="radiogroup" aria-label="默认协作方式">
        {PERMISSION_OPTIONS.map((opt) => {
          const active = visiblePermissionMode(mode) === opt.mode;
          return (
            <button
              key={opt.mode}
              type="button"
              role="radio"
              aria-checked={active}
              className={a.permissionTile}
              onClick={() => {
                if (mode !== opt.mode) {
                  void send({ type: 'set_agent_permission_mode', mode: opt.mode });
                }
              }}
            >
              <span className={a.permissionHead}>
                <Icon icon={opt.icon} size={15} />
                <strong>{opt.title}</strong>
                {active && (
                  <span className={a.agentTileCheck} aria-hidden="true">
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
  );
}

/** 面向 C 端创作者的 AI 导演设置：主卡片配置内置导演，折叠开发者选项提供外部 CLI/ACP 分栏。 */
export function AgentSettingsView({ snapshot, send }: { snapshot: WorkbenchSnapshot; send: Send }) {
  const catalog = useProviderCatalog();
  const [saving, setSaving] = useState(false);
  const { connection } = snapshot.session;
  const meta = deriveSettingsMeta(snapshot, catalog);
  const [inspectedId, setInspectedId] = useState<string>(() => meta.initialInspected);
  const inspectedAgent =
    inspectedId === CUSTOM_AGENT_ID
      ? undefined
      : (meta.visibleAgents.find((agent) => agent.id === inspectedId) ?? meta.builtinAgent);

  async function selectAgent(next: AgentLike | null) {
    if (saving) return;
    setSaving(true);
    try {
      await send({
        type: 'set_preferred_agent',
        preferredAgent: next ? toMutableAgent(next) : null,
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
    <div className={a.root}>
      <div className={a.topBar}>
        <div className={a.topTitleGroup}>
          <h3 className={a.topTitle}>Linetest 内置 AI 导演</h3>
        </div>
        <div className={a.topMeta}>
          <span className={a.statusPill} data-status={connection.status}>
            <i aria-hidden="true" />
            {meta.activeName
              ? `${CONNECTION_LABELS[connection.status]} · ${meta.activeName}`
              : CONNECTION_LABELS[connection.status]}
          </span>
        </div>
      </div>

      <section className={a.primaryCard} aria-label="Linetest 内置 AI 导演">
        <div className={d.detailHead}>
          <div className={d.detailTitle}>
            <ProviderGlyph id={BUILTIN_DIRECTOR.id} size={20} />
            <h3>Linetest</h3>
            <Badge tone={meta.builtinBadge.tone}>{meta.builtinBadge.label}</Badge>
          </div>
          <div className={d.detailHeadRight}>
            {meta.builtinIsDefault ? (
              <Badge tone="accent">当前默认</Badge>
            ) : (
              <Button
                size="sm"
                variant="subtle"
                disabled={saving}
                onClick={() => void selectAgent(toMutableAgent(meta.builtinAgent))}
              >
                切回内置导演
              </Button>
            )}
          </div>
        </div>
        {catalog ? (
          <BuiltinDirectorSettings snapshot={snapshot} send={send} catalog={catalog} />
        ) : (
          <div className={d.detailRowStacked}>
            <div className={d.rowLabel}>
              <strong>模型目录</strong>
              <small>
                {catalog === undefined
                  ? '正在读取模型目录…'
                  : '模型目录缺失或损坏，请重新安装 Linetest。'}
              </small>
            </div>
          </div>
        )}
        <WebResearchSettings snapshot={snapshot} send={send} />
      </section>

      {connection.status === 'failed' && (
        <p className={a.settingsAlert} role="alert">
          {userError(connection.message, '导演连接失败，请重试。')}
        </p>
      )}

      <CollaborationSection mode={snapshot.agentPermissionMode} send={send} />

      <ExternalAgentsSection
        snapshot={snapshot}
        visibleAgents={meta.visibleAgents}
        builtinAgent={meta.builtinAgent}
        availabilityById={meta.availabilityById}
        inspectedId={inspectedId}
        setInspectedId={setInspectedId}
        inspectedAgent={inspectedAgent}
        isCustom={meta.isCustom}
        usesExternalPreferred={meta.usesExternalPreferred}
        savedProviderLabel={meta.savedProviderLabel}
        saving={saving}
        setSaving={setSaving}
        send={send}
        onSelectAgent={(next) => void selectAgent(next)}
        onPrepareAdapter={(agentId) => void prepareAdapter(agentId)}
      />
    </div>
  );
}
