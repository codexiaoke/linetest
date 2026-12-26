import { hasBuiltinKey, savedLabel } from './builtin/accounts';
import {
  AGENT_PRESETS,
  BUILTIN_DIRECTOR,
  type BuiltinProviderCatalog,
  type DesktopRequest,
  type WorkbenchSnapshot,
} from '@linetest/contracts';

export type AgentLike = NonNullable<WorkbenchSnapshot['preferredAgent']>;
export type AvailabilityLike = WorkbenchSnapshot['agentAvailability'][number];
export type SessionConfig = WorkbenchSnapshot['session']['configOptions'][number];

export const AGENT_NAMES: Record<string, string> = {
  builtin: 'Linetest',
  codex: 'Codex',
  claude: 'Claude',
  gemini: 'Gemini',
  antigravity: 'Antigravity',
  opencode: 'OpenCode',
  pi: 'Pi',
};

export const AGENT_LONG_LABELS: Record<string, string> = {
  builtin: 'Linetest',
  codex: 'Codex ACP (codex-acp)',
  pi: 'Pi ACP (pi-acp)',
  claude: 'Claude ACP',
  opencode: 'OpenCode ACP',
  gemini: 'Gemini ACP',
  antigravity: 'Antigravity ACP (agy)',
};

export const CONNECTION_LABELS = {
  disconnected: '未连接',
  connecting: '连接中',
  ready: '已连接',
  failed: '连接失败',
} as const;

export const CUSTOM_AGENT_ID = '__custom__';

const EFFORT_LABELS = new Map([
  ['minimal', '最低'],
  ['low', '低'],
  ['medium', '中'],
  ['high', '高'],
  ['xhigh', '极高'],
  ['extra', '极高'],
  ['max', '最高'],
  ['off', '关闭'],
  ['none', '关闭'],
]);

export function effortLabel(label: string): string {
  const normalized = label
    .trim()
    .replace(/^(?:thinking|reasoning|effort|思考|推理)\s*[:：]\s*/i, '');
  return EFFORT_LABELS.get(normalized.toLowerCase()) ?? normalized;
}

export function sameAgent(aItem: AgentLike, bItem: AgentLike | null | undefined): boolean {
  return (
    Boolean(bItem) &&
    aItem.id === bItem?.id &&
    aItem.command === bItem.command &&
    aItem.args.length === bItem.args.length &&
    aItem.args.every((arg, i) => arg === bItem.args[i])
  );
}

export function toMutableAgent(agent: AgentLike) {
  return { id: agent.id, command: agent.command, args: [...agent.args] };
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

/** 将会话下发的平铺配置归类为模型、思考深度与折叠的高级选项。 */
export function partitionSessionConfigs(configs: readonly SessionConfig[]) {
  let model: SessionConfig | undefined;
  let thinking: SessionConfig | undefined;
  const extras: SessionConfig[] = [];
  for (const item of configs) {
    const key = (item.id + ' ' + item.label).toLowerCase();
    if (!model && /(model|模型)/.test(key)) {
      model = item;
    } else if (!thinking && /(reason|think|effort|思考|推理)/.test(key)) {
      thinking = item;
    } else {
      extras.push(item);
    }
  }
  return { model, thinking, extras };
}

export function isBooleanConfig(config: SessionConfig): boolean {
  return (
    config.options.length === 2 &&
    config.options.some((o) => o.id === 'true') &&
    config.options.some((o) => o.id === 'false')
  );
}

export function adapterSourceLabel(source: AvailabilityLike['adapterSource']): string {
  switch (source) {
    case 'bundled':
      return '内置适配';
    case 'managed':
      return '托管适配';
    case 'native':
      return '原生支持';
    default:
      return '已安装';
  }
}

export function availabilityHint(item: AvailabilityLike | undefined, installed: boolean): string {
  if (!item) return installed ? '已安装' : '预设';
  if (item.id === 'builtin') {
    if (item.status === 'missing_key') return '未配置模型 Key';
    if (item.status === 'missing_bundle') return '随包文件缺失';
    return '已就绪';
  }
  if (item.preparing) return '正在准备适配器…';
  if (item.status === 'ready') return `已就绪 · ${adapterSourceLabel(item.adapterSource)}`;
  if (item.status === 'needs_adapter') return '已装 CLI · 待准备适配器';
  return `未检测到 ${item.cliCommand} CLI`;
}

export function statusBadge(
  info: AvailabilityLike | undefined,
  installed: boolean,
): { label: string; tone: 'default' | 'accent' | 'warning' | 'danger' | 'success' } {
  if (!info) {
    return installed ? { label: '已安装', tone: 'success' } : { label: '预设', tone: 'default' };
  }
  if (info.status === 'ready') return { label: '已就绪', tone: 'success' };
  if (info.status === 'missing_key') return { label: '未配置 Key', tone: 'warning' };
  if (info.status === 'missing_bundle') return { label: '文件缺失', tone: 'danger' };
  if (info.status === 'needs_adapter') return { label: '待准备适配', tone: 'warning' };
  return { label: '未安装 CLI', tone: 'default' };
}

export function orderedOtherAgents(
  availability: readonly AvailabilityLike[],
  detected: readonly AgentLike[],
): AgentLike[] {
  const others = availability.filter((item) => item.id !== BUILTIN_DIRECTOR.id);
  if (others.length > 0) {
    return [
      ...others.filter((item) => item.status === 'ready'),
      ...others.filter((item) => item.status === 'needs_adapter'),
      ...others.filter((item) => item.status === 'missing_cli'),
    ].map((item) => item.agent);
  }
  return detected.length > 0
    ? detected.filter((agent) => agent.id !== BUILTIN_DIRECTOR.id)
    : [...AGENT_PRESETS];
}

function resolveInitialInspected(
  isCustom: boolean,
  matchedPreset: AgentLike | undefined,
  otherAgents: readonly AgentLike[],
): string {
  if (isCustom) return CUSTOM_AGENT_ID;
  if (matchedPreset && matchedPreset.id !== BUILTIN_DIRECTOR.id) return matchedPreset.id;
  return otherAgents[0]?.id ?? BUILTIN_DIRECTOR.id;
}

function isBuiltinDefault(
  builtinAgent: AgentLike,
  preferred: WorkbenchSnapshot['preferredAgent'],
  connection: WorkbenchSnapshot['session']['connection'],
  firstDetected: AgentLike | undefined,
): boolean {
  if (sameAgent(builtinAgent, preferred)) return true;
  if (preferred) return false;
  const activeAgentId = connection.status === 'ready' ? connection.agentId : firstDetected?.id;
  return !activeAgentId || activeAgentId === BUILTIN_DIRECTOR.id;
}

export function deriveSettingsMeta(
  snapshot: WorkbenchSnapshot,
  catalog: BuiltinProviderCatalog | null | undefined,
) {
  const { connection } = snapshot.session;
  const preferred = snapshot.preferredAgent;
  const detected = snapshot.detectedAgents ?? [];
  const availability = snapshot.agentAvailability ?? [];
  const availabilityById = new Map(availability.map((item) => [item.id, item]));
  const otherAgents = orderedOtherAgents(availability, detected);
  const builtinAgent = availabilityById.get(BUILTIN_DIRECTOR.id)?.agent ?? BUILTIN_DIRECTOR;
  const builtinInfo = availabilityById.get(BUILTIN_DIRECTOR.id);
  const ready = hasBuiltinKey(snapshot);
  if (builtinInfo && builtinInfo.status !== 'missing_bundle') {
    availabilityById.set(BUILTIN_DIRECTOR.id, {
      ...builtinInfo,
      status: ready ? 'ready' : 'missing_key',
    });
  }
  const builtinBadge = builtinInfo
    ? statusBadge(availabilityById.get(BUILTIN_DIRECTOR.id), ready)
    : ready
      ? { label: '已就绪', tone: 'success' as const }
      : { label: '未配置 Key', tone: 'warning' as const };
  const visibleAgents = [builtinAgent, ...otherAgents];
  const matchedPreset = visibleAgents.find((agent) => sameAgent(agent, preferred));
  const isCustom = Boolean(preferred && !matchedPreset);
  const activeName =
    connection.status === 'ready' && connection.agentId
      ? (AGENT_NAMES[connection.agentId] ?? connection.agentId)
      : undefined;

  return {
    availabilityById,
    builtinAgent,
    builtinBadge,
    builtinIsDefault: isBuiltinDefault(builtinAgent, preferred, connection, detected[0]),
    visibleAgents,
    isCustom,
    usesExternalPreferred: Boolean(preferred && preferred.id !== BUILTIN_DIRECTOR.id),
    activeName,
    savedProviderLabel: savedLabel(snapshot, catalog),
    initialInspected: resolveInitialInspected(isCustom, matchedPreset, otherAgents),
  };
}
