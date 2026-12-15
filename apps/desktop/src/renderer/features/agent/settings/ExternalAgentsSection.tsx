import { BUILTIN_DIRECTOR, type WorkbenchSnapshot } from '@linetest/contracts';
import { Add01Icon } from '@hugeicons/core-free-icons';
import type { Send } from '../../../shared/model';
import { Badge, Disclosure, Icon, Switch } from '../../../shared/ui';
import {
  AGENT_NAMES,
  CUSTOM_AGENT_ID,
  availabilityHint,
  sameAgent,
  toMutableAgent,
  type AgentLike,
  type AvailabilityLike,
} from './agent-settings-helpers';
import { ExternalAgentDetail, PreparableAdaptersList } from './ExternalAgentDetail';
import { ProviderGlyph } from './ProviderGlyph';
import a from './AgentSettings.module.css';
import d from './AgentSettingsDetail.module.css';
import e from './ExternalAgentsSection.module.css';

function railTone(status: AvailabilityLike['status'] | undefined): 'ready' | 'warning' | undefined {
  if (status === 'ready') return 'ready';
  if (status === 'missing_key' || status === 'needs_adapter') return 'warning';
  return undefined;
}

function ExternalAgentRailRow({
  agent,
  info,
  installed,
  isDefault,
  isSelected,
  builtinDirector,
  savedProviderLabel,
  saving,
  onInspect,
  onToggleDefault,
}: {
  agent: AgentLike;
  info: AvailabilityLike | undefined;
  installed: boolean;
  isDefault: boolean;
  isSelected: boolean;
  builtinDirector: WorkbenchSnapshot['builtinDirector'];
  savedProviderLabel: string | undefined;
  saving: boolean;
  onInspect: () => void;
  onToggleDefault: (checked: boolean) => void;
}) {
  const name = AGENT_NAMES[agent.id] ?? agent.id;
  const isBuiltin = agent.id === BUILTIN_DIRECTOR.id;
  const subtitle =
    isBuiltin && savedProviderLabel && info?.status !== 'missing_bundle'
      ? `已就绪 · ${savedProviderLabel}`
      : availabilityHint(info, installed);

  return (
    <div className={e.railRow} data-selected={isSelected} data-status={info?.status}>
      <button
        type="button"
        role="tab"
        aria-selected={isSelected}
        className={e.railSelectBtn}
        onClick={onInspect}
      >
        <span className={e.railIcon}>
          <ProviderGlyph id={agent.id} size={18} />
        </span>
        <span className={e.railCopy}>
          <span className={e.railNameLine}>
            <span className={e.railName}>{name}</span>
            {isBuiltin && builtinDirector?.model && (
              <span className={e.railMetaTag}>{builtinDirector.model}</span>
            )}
          </span>
          <span className={e.railSub} data-tone={railTone(info?.status)}>
            {subtitle}
          </span>
        </span>
      </button>
      <span className={e.railSwitch}>
        <Switch
          aria-label={`设为默认 AI 助手 · ${name}`}
          checked={isDefault}
          disabled={saving}
          onChange={onToggleDefault}
        />
      </span>
    </div>
  );
}

export interface ExternalAgentsSectionProps {
  readonly snapshot: WorkbenchSnapshot;
  readonly visibleAgents: readonly AgentLike[];
  readonly builtinAgent: AgentLike;
  readonly availabilityById: ReadonlyMap<string, AvailabilityLike>;
  readonly inspectedId: string;
  readonly setInspectedId: (id: string) => void;
  readonly inspectedAgent: AgentLike | undefined;
  readonly isCustom: boolean;
  readonly usesExternalPreferred: boolean;
  readonly savedProviderLabel: string | undefined;
  readonly saving: boolean;
  readonly setSaving: (saving: boolean) => void;
  readonly send: Send;
  readonly onSelectAgent: (next: AgentLike | null) => void;
  readonly onPrepareAdapter: (agentId: string) => void;
}

/** 开发者选项：本机外部 AI 工具（CLI / ACP）的左列表右详情分栏配置。 */
export function ExternalAgentsSection(props: ExternalAgentsSectionProps) {
  const { snapshot, inspectedId, setInspectedId, inspectedAgent, saving, onSelectAgent } = props;
  const preferred = snapshot.preferredAgent;
  const detected = snapshot.detectedAgents ?? [];
  const availability = snapshot.agentAvailability ?? [];
  const firstDetected = detected[0];
  const inspectedInfo = inspectedAgent ? props.availabilityById.get(inspectedAgent.id) : undefined;
  const inspectedInstalled = inspectedAgent
    ? detected.some((item) => item.id === inspectedAgent.id)
    : false;
  const externalPreparable = availability.filter(
    (item) =>
      item.status === 'needs_adapter' &&
      item.canPrepareAdapter &&
      item.id !== (inspectedId === CUSTOM_AGENT_ID ? undefined : inspectedAgent?.id),
  );

  return (
    <div className={e.devWrap}>
      <Disclosure
        title="开发者选项：接入本机外部 AI 工具 (CLI / ACP)"
        defaultOpen={props.usesExternalPreferred}
      >
        <div className={e.devBody}>
          <div className={a.topBar}>
            <div className={a.topTitleGroup}>
              <small className={d.disclosureNote}>
                如果你本机已经安装了 Codex、Claude、Gemini、Pi 或 OpenCode
                等命令行助手，可在这里切换接入。
              </small>
            </div>
            <div className={a.topMeta}>
              <span className={e.autoToggle}>
                <span>
                  <strong>自动选择</strong>
                  {!preferred && firstDetected
                    ? ` · ${AGENT_NAMES[firstDetected.id] ?? firstDetected.id}`
                    : ''}
                </span>
                <Switch
                  aria-label="自动选择 AI 助手"
                  checked={!preferred}
                  disabled={saving}
                  onChange={(checked) =>
                    onSelectAgent(
                      checked ? null : toMutableAgent(inspectedAgent ?? props.builtinAgent),
                    )
                  }
                />
              </span>
            </div>
          </div>

          <div className={e.splitCard} aria-label="AI 助手提供方配置">
            <div className={e.rail}>
              <div
                className={e.railList}
                role="tablist"
                aria-label="提供方列表"
                aria-orientation="vertical"
              >
                {props.visibleAgents.map((agent) => (
                  <ExternalAgentRailRow
                    key={agent.id}
                    agent={agent}
                    info={props.availabilityById.get(agent.id)}
                    installed={detected.some((item) => item.id === agent.id)}
                    isDefault={sameAgent(agent, preferred)}
                    isSelected={inspectedId !== CUSTOM_AGENT_ID && inspectedAgent?.id === agent.id}
                    builtinDirector={
                      snapshot.builtinProviders?.length ? undefined : snapshot.builtinDirector
                    }
                    savedProviderLabel={props.savedProviderLabel}
                    saving={saving}
                    onInspect={() => setInspectedId(agent.id)}
                    onToggleDefault={(checked) => {
                      setInspectedId(agent.id);
                      onSelectAgent(checked ? toMutableAgent(agent) : null);
                    }}
                  />
                ))}
              </div>
              <button
                type="button"
                className={e.railAddBtn}
                data-selected={inspectedId === CUSTOM_AGENT_ID}
                onClick={() => setInspectedId(CUSTOM_AGENT_ID)}
              >
                <Icon icon={Add01Icon} size={15} />
                <span>自定义启动命令</span>
                {props.isCustom && (
                  <span className={e.railAddBadge}>
                    <Badge tone="accent">已启用</Badge>
                  </span>
                )}
              </button>
            </div>

            <div className={d.detail} role="tabpanel">
              <ExternalAgentDetail
                inspectedId={inspectedId}
                inspectedAgent={inspectedAgent}
                inspectedInfo={inspectedInfo}
                inspectedInstalled={inspectedInstalled}
                preferred={preferred}
                isCustom={props.isCustom}
                saving={saving}
                setSaving={props.setSaving}
                send={props.send}
                onSelectAgent={onSelectAgent}
                onPrepareAdapter={props.onPrepareAdapter}
              />
            </div>
          </div>

          <PreparableAdaptersList
            items={externalPreparable}
            saving={saving}
            onPrepareAdapter={props.onPrepareAdapter}
          />
        </div>
      </Disclosure>
    </div>
  );
}
