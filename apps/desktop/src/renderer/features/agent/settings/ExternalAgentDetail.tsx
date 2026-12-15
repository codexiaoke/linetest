import { BUILTIN_DIRECTOR, type WorkbenchSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { Badge, Button } from '../../../shared/ui';
import {
  AGENT_NAMES,
  CUSTOM_AGENT_ID,
  adapterSourceLabel,
  availabilityHint,
  customAgentRequest,
  sameAgent,
  statusBadge,
  toMutableAgent,
  type AgentLike,
  type AvailabilityLike,
} from './agent-settings-helpers';
import { CustomCommandDetail } from './CustomAgentDialog';
import { ProviderGlyph } from './ProviderGlyph';
import d from './AgentSettingsDetail.module.css';
import e from './ExternalAgentsSection.module.css';

export function PreparableAdaptersList({
  items,
  saving,
  onPrepareAdapter,
}: {
  items: readonly AvailabilityLike[];
  saving: boolean;
  onPrepareAdapter: (agentId: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div className={e.adapterPrepareList}>
      {items.map((item) => {
        const name = AGENT_NAMES[item.id] ?? item.id;
        return (
          <div key={item.id} className={e.adapterPrepareRow}>
            <div className={e.adapterPrepareCopy}>
              <strong>已检测到本机 {item.cliCommand} CLI</strong>
              <small>
                {item.prepareError ?? `点击在应用私有目录准备 ${name} ACP 适配器，不修改全局环境。`}
              </small>
            </div>
            <Button
              size="sm"
              variant="primary"
              disabled={saving || item.preparing}
              onClick={() => onPrepareAdapter(item.id)}
            >
              {item.preparing ? '准备中…' : `准备 ${name} 适配器`}
            </Button>
          </div>
        );
      })}
    </div>
  );
}

function AgentEnvironmentRows({
  agent,
  agentName,
  info,
  installed,
  badge,
  saving,
  onPrepareAdapter,
}: {
  agent: AgentLike;
  agentName: string;
  info: AvailabilityLike | undefined;
  installed: boolean;
  badge: ReturnType<typeof statusBadge>;
  saving: boolean;
  onPrepareAdapter: (agentId: string) => void;
}) {
  return (
    <div className={d.detailRows}>
      <div className={d.detailRow}>
        <div className={d.rowLabel}>
          <strong>状态</strong>
          <small>{availabilityHint(info, installed)}</small>
        </div>
        <div className={d.rowControl}>
          <Badge tone={badge.tone}>{badge.label}</Badge>
        </div>
      </div>

      <h4 className={d.detailSectionTitle}>运行环境</h4>

      <div className={d.detailRow}>
        <div className={d.rowLabel}>
          <strong>本机 CLI 命令</strong>
          <small>通过本机已登录的命令行直接拉起，复用现有账户</small>
        </div>
        <div className={d.rowControl}>
          <code className={d.monoValue}>{info?.cliCommand ?? agent.command}</code>
        </div>
      </div>

      {info?.status === 'ready' && (
        <div className={d.detailRow}>
          <div className={d.rowLabel}>
            <strong>协议适配</strong>
            <small>用于与 Linetest 工作台工具桥接通信</small>
          </div>
          <div className={d.rowControl}>
            <Badge tone="default">{adapterSourceLabel(info.adapterSource)}</Badge>
          </div>
        </div>
      )}

      {info?.status === 'needs_adapter' && info.canPrepareAdapter && (
        <div className={d.detailRow}>
          <div className={d.rowLabel}>
            <strong>准备适配器</strong>
            <small>
              {info.prepareError ?? `在应用私有目录准备 ${agentName} ACP 适配器，不修改全局环境。`}
            </small>
          </div>
          <div className={d.rowControl}>
            <Button
              size="sm"
              variant="primary"
              disabled={saving || info.preparing}
              onClick={() => onPrepareAdapter(agent.id)}
            >
              {info.preparing ? '准备中…' : `准备 ${agentName} 适配器`}
            </Button>
          </div>
        </div>
      )}

      {info?.status === 'missing_cli' && (
        <div className={d.detailRowStacked}>
          <div className={d.rowLabel}>
            <strong>未检测到本机 CLI</strong>
            <small>
              安装并登录 <code>{info.cliCommand}</code> 后重启或重新打开设置即可自动识别。
            </small>
          </div>
        </div>
      )}
    </div>
  );
}

/** 外部 AI 助手设置分栏的右侧详情面板：展示自定义命令、内置提示或本机 CLI 详情。 */
export function ExternalAgentDetail({
  inspectedId,
  inspectedAgent,
  inspectedInfo,
  inspectedInstalled,
  preferred,
  isCustom,
  saving,
  setSaving,
  send,
  onSelectAgent,
  onPrepareAdapter,
}: {
  inspectedId: string;
  inspectedAgent: AgentLike | undefined;
  inspectedInfo: AvailabilityLike | undefined;
  inspectedInstalled: boolean;
  preferred: WorkbenchSnapshot['preferredAgent'];
  isCustom: boolean;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  send: Send;
  onSelectAgent: (next: AgentLike | null) => void;
  onPrepareAdapter: (agentId: string) => void;
}) {
  if (inspectedId === CUSTOM_AGENT_ID) {
    return (
      <CustomCommandDetail
        isCustom={isCustom}
        preferred={preferred}
        saving={saving}
        onResetAuto={() => onSelectAgent(null)}
        onSaveCustom={async (formData) => {
          if (saving) return;
          setSaving(true);
          try {
            await send(customAgentRequest(formData));
          } finally {
            setSaving(false);
          }
        }}
      />
    );
  }
  if (inspectedAgent?.id === BUILTIN_DIRECTOR.id) {
    return (
      <div className={d.detailRowStacked}>
        <div className={d.rowLabel}>
          <strong>Linetest 内置导演</strong>
          <small>请在上方「Linetest 内置 AI 导演」主卡片中直接配置厂商、模型与密钥。</small>
        </div>
      </div>
    );
  }
  if (!inspectedAgent) return null;

  const badge = statusBadge(inspectedInfo, inspectedInstalled);
  const agentName = AGENT_NAMES[inspectedAgent.id] ?? inspectedAgent.id;

  return (
    <>
      <div className={d.detailHead}>
        <div className={d.detailTitle}>
          <ProviderGlyph id={inspectedAgent.id} size={20} />
          <h3>{agentName}</h3>
          <Badge tone={badge.tone}>{badge.label}</Badge>
        </div>
        <div className={d.detailHeadRight}>
          {sameAgent(inspectedAgent, preferred) ? (
            <Badge tone="accent">当前默认</Badge>
          ) : (
            <Button
              size="sm"
              variant="subtle"
              disabled={saving}
              onClick={() => onSelectAgent(toMutableAgent(inspectedAgent))}
            >
              设为默认
            </Button>
          )}
        </div>
      </div>
      <AgentEnvironmentRows
        agent={inspectedAgent}
        agentName={agentName}
        info={inspectedInfo}
        installed={inspectedInstalled}
        badge={badge}
        saving={saving}
        onPrepareAdapter={onPrepareAdapter}
      />
    </>
  );
}
