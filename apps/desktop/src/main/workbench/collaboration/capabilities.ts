import {
  BUILTIN_DIRECTOR,
  SUBAGENT_READ_ONLY_VIDEO_TOOLS,
  type OrchestratorAgentTarget,
  type PreferredAgent,
  type VideoToolInput,
  type VideoToolOutput,
} from '@linetest/contracts';
import {
  runAcpSubagent,
  runBuiltinSubagent,
  type SubagentReadOnlyExecutor,
  type SubagentRunInput,
  type SubagentRunResult,
} from '../../agent/orchestration/index.js';
import { ProviderRegistry, createRedactor } from '../../agent/builtin/engine/index.js';
import { BuiltinWorkerHost } from '../../agent/builtin/worker-host.js';
import type { OpenWork, WorkbenchHostContext } from '../types.js';

export interface ResolvedSubagentTarget {
  readonly target: string;
  readonly agentId: string;
  readonly label: string;
  /** 仅本机外部 ACP 子智能体开放经核验素材 localPath，内置云端模型保持隐藏。 */
  readonly exposeLocalPaths: boolean;
  readonly run: (
    input: SubagentRunInput,
    executor: SubagentReadOnlyExecutor,
  ) => Promise<SubagentRunResult>;
}

interface CatalogEntry {
  readonly spec: OrchestratorAgentTarget;
  readonly aliases: readonly string[];
  readonly acpAgent?: PreferredAgent;
}

const norm = (value: string) => value.trim().toLowerCase();

const AGENT_LABELS: Record<string, string> = {
  builtin: '内置导演',
  codex: 'Codex',
  pi: 'Pi',
  claude: 'Claude',
  opencode: 'OpenCode',
  gemini: 'Gemini',
  antigravity: 'Antigravity',
};

const agentLabel = (agent: PreferredAgent) => AGENT_LABELS[agent.id] ?? agent.id;

function builtinRegistryFor(ctx: WorkbenchHostContext) {
  return new ProviderRegistry(
    {
      builtinProviders: ctx.preferences.builtinProviders,
      builtinDirector: ctx.preferences.builtinDirector,
    },
    ctx.agents.builtinBundle?.catalog,
  );
}

function collectBuiltinEntries(
  ctx: WorkbenchHostContext,
  clean: (text: string) => string,
): CatalogEntry[] {
  const registry = builtinRegistryFor(ctx);
  if (!registry.hasModels) return [];
  const disclosed = Boolean(ctx.preferences.builtinDisclosureAccepted);
  const workerReady = Boolean(ctx.agents.builtinBundle || ctx.options.createBuiltinWorker);
  const available = disclosed && workerReady;
  const note = !disclosed
    ? '需先在桌面端确认使用内置模型数据说明'
    : !workerReady
      ? '内置导演组件不可用'
      : undefined;
  const modelConfig = registry.configs().find((item) => item.id === 'model');
  return (modelConfig?.options ?? []).map((item) => {
    const account = ctx.preferences.builtinProviders.find((a) => item.id.startsWith(a.id + '/'));
    const modelId = account ? item.id.slice(account.id.length + 1) : item.id;
    const provider = account?.provider ?? ctx.preferences.builtinDirector?.provider;
    const label = clean(item.label);
    const target = 'builtin:' + item.id;
    const aliases = [
      target,
      item.id,
      label,
      ...label.split(' / '),
      ...(provider ? [provider] : []),
      modelId,
    ];
    return {
      spec: {
        target,
        channel: 'builtin',
        agentId: BUILTIN_DIRECTOR.id,
        label,
        ...(provider ? { provider: clean(provider) } : {}),
        model: clean(modelId),
        available,
        ...(note ? { note } : {}),
      },
      aliases,
    };
  });
}

function collectAcpEntries(
  ctx: WorkbenchHostContext,
  clean: (text: string) => string,
): CatalogEntry[] {
  return ctx.agents.detectedAgents
    .filter((agent) => agent.id !== BUILTIN_DIRECTOR.id)
    .map((agent) => {
      const target = 'acp:' + agent.id;
      const cached = ctx.agents.cachedConfigsFor(agent);
      const modelConfig = cached?.find((item) => item.id === 'model');
      const models = modelConfig?.options.map((opt) => ({
        id: clean(opt.id),
        label: clean(opt.label),
      }));
      const label = clean(agentLabel(agent));
      const extraAliases = agent.id === 'antigravity' ? ['agy'] : [];
      const aliases = [
        target,
        agent.id,
        label,
        ...extraAliases,
        ...(models?.flatMap((m) => [m.id, m.label]) ?? []),
      ];
      return {
        spec: {
          target,
          channel: 'acp',
          agentId: agent.id,
          label,
          ...(models?.length ? { models } : {}),
          available: true,
        },
        aliases,
        acpAgent: agent,
      };
    });
}

function collectCatalog(ctx: WorkbenchHostContext): CatalogEntry[] {
  const clean = createRedactor(ctx.preferences, ctx.redact).text;
  return [...collectBuiltinEntries(ctx, clean), ...collectAcpEntries(ctx, clean)];
}

function currentDirectorSummary(ctx: WorkbenchHostContext, work: OpenWork) {
  const clean = createRedactor(ctx.preferences, ctx.redact).text;
  const active = work.selectedAgent ?? ctx.agents.detectedAgents[0] ?? null;
  if (!active) return null;
  const modelOption = work.editor.log.state.configOptions.find((item) => item.id === 'model');
  const modelLabel =
    modelOption?.options.find((opt) => opt.id === modelOption.value)?.label ?? modelOption?.value;
  return {
    agentId: active.id,
    label: clean(agentLabel(active)),
    ...(modelLabel ? { model: clean(modelLabel) } : {}),
  };
}

// 只返回发起对话的最近审片入口。失败、运行中或用户另有私下追问时不指向过期任务，也不带出正文。
function latestReview(work: OpenWork, conversationId: string) {
  const history = work.editor.repo.index.assistants.list(conversationId);
  const last = history.findLast((t) => t.role === 'review' && t.origin === 'delegated');
  if (
    !last?.target ||
    !last.threadId ||
    last.status !== 'completed' ||
    history.findLast((t) => t.threadId === last.threadId) !== last
  )
    return;
  return {
    taskId: last.id,
    target: last.target,
    label: last.label,
    title: last.title || '独立审片',
  };
}

/** 列出当前可委派的全部内置模型与本机外部 ACP 通道，供主导演调用 `orchestrator_capabilities`。 */
export function listOrchestratorCapabilities(
  ctx: WorkbenchHostContext,
  work: OpenWork,
  conversationId: string,
  input: VideoToolInput<'orchestrator_capabilities'>,
): VideoToolOutput<'orchestrator_capabilities'> {
  const query = input.search ? norm(input.search) : '';
  const words = query.split(/[\s:/]+/u).filter(Boolean);
  const entries = collectCatalog(ctx).filter(
    (entry) =>
      !words.length ||
      words.every((word) => entry.aliases.some((alias) => norm(alias).includes(word))),
  );
  const childTools = [
    ...SUBAGENT_READ_ONLY_VIDEO_TOOLS,
    ...(ctx.preferences.webResearch.enabled ? ['web_search', 'web_fetch'] : []),
  ];
  return {
    currentAgent: currentDirectorSummary(ctx, work),
    latestReview: latestReview(work, conversationId),
    targets: entries.map((entry) => entry.spec),
    childTools,
  };
}

function buildBuiltinRunner(
  ctx: WorkbenchHostContext,
  target: string,
  clean: (text: string) => string,
): ResolvedSubagentTarget {
  if (!ctx.preferences.builtinDisclosureAccepted) {
    throw new Error('请先在界面确认内置模型使用说明后再委派该模型');
  }
  const bundle = ctx.agents.builtinBundle;
  const create = ctx.options.createBuiltinWorker;
  if (!bundle && !create) throw new Error('内置导演组件不可用');
  const registry = builtinRegistryFor(ctx);
  registry.configure('model', target.slice('builtin:'.length));
  const model = registry.main;
  return {
    target,
    agentId: BUILTIN_DIRECTOR.id,
    label: clean(model.accountName + ' / ' + model.name),
    exposeLocalPaths: false,
    run: (input, executor) => {
      const worker =
        create?.(() => {}) ?? new BuiltinWorkerHost(bundle ? { entryPath: bundle.entryPath } : {});
      return runBuiltinSubagent(input, {
        worker,
        config: model.config,
        supportsImages: model.supportsImages,
        executor,
      });
    },
  };
}

function buildAcpRunner(
  ctx: WorkbenchHostContext,
  agent: PreferredAgent,
  model: string | undefined,
  clean: (text: string) => string,
): ResolvedSubagentTarget {
  const resolution = ctx.agents.resolution();
  const name = agentLabel(agent);
  const label = model ? `${name} / ${model}` : name;
  return {
    target: 'acp:' + agent.id,
    agentId: agent.id,
    label: clean(label),
    exposeLocalPaths: true,
    run: (input, executor) =>
      runAcpSubagent(input, {
        target: agent,
        model,
        resolution,
        bridgeEntry: ctx.options.bridgeEntry,
        executor,
      }),
  };
}

function defaultTargetId(ctx: WorkbenchHostContext, work: OpenWork): string | undefined {
  const active = work.selectedAgent ?? ctx.agents.detectedAgents[0] ?? null;
  if (!active) return undefined;
  if (active.id === BUILTIN_DIRECTOR.id) {
    const modelOption = work.editor.log.state.configOptions.find((item) => item.id === 'model');
    if (modelOption?.value) return 'builtin:' + modelOption.value;
    const registry = builtinRegistryFor(ctx);
    const first = registry.configs().find((item) => item.id === 'model')?.value;
    return first ? 'builtin:' + first : undefined;
  }
  return 'acp:' + active.id;
}

function matchEntry(entries: readonly CatalogEntry[], requested: string): CatalogEntry {
  const exact = entries.find(
    (entry) =>
      entry.spec.target === requested ||
      (entry.spec.channel === 'acp' && entry.spec.agentId === requested),
  );
  if (exact) return exact;
  const query = norm(requested);
  const exactAlias = entries.filter((entry) =>
    entry.aliases.some((alias) => norm(alias) === query),
  );
  if (exactAlias.length === 1 && exactAlias[0]) return exactAlias[0];
  const fuzzy = (exactAlias.length ? exactAlias : entries).filter((entry) =>
    entry.aliases.some((alias) => norm(alias).includes(query)),
  );
  if (fuzzy.length === 1 && fuzzy[0]) return fuzzy[0];
  if (fuzzy.length > 1) {
    const options = fuzzy.map((e) => `${e.spec.label} (${e.spec.target})`).join('、');
    throw new Error(`「${requested}」匹配到多个可用目标，请传精确 target：${options}`);
  }
  const available = entries
    .filter((e) => e.spec.available)
    .map((e) => `${e.spec.label} (${e.spec.target})`)
    .join('、');
  throw new Error(
    available
      ? `未找到可用的子智能体「${requested}」。当前可用：${available}`
      : `未找到可用的子智能体「${requested}」，请先在「设置 → AI 导演」配置模型或外部通道`,
  );
}

/** 解析具体可运行的子智能体目标；严禁静默替换为其他不可用或未点名的厂商。 */
export function resolveSubagentTarget(
  ctx: WorkbenchHostContext,
  work: OpenWork,
  requestedTarget?: string,
  requestedModel?: string,
): ResolvedSubagentTarget {
  const clean = createRedactor(ctx.preferences, ctx.redact).text;
  const targetRef = requestedTarget?.trim() || defaultTargetId(ctx, work);
  if (!targetRef)
    throw new Error('尚未配置可用的子智能体，请先调用 orchestrator_capabilities 检查');
  const entries = collectCatalog(ctx);
  const matched = matchEntry(entries, targetRef);
  if (!matched.spec.available) {
    throw new Error(matched.spec.note ?? `子智能体 ${matched.spec.label} 当前不可用`);
  }
  if (matched.spec.channel === 'builtin') {
    return buildBuiltinRunner(ctx, matched.spec.target, clean);
  }
  if (!matched.acpAgent) throw new Error(`未找到可用的外部通道 ${matched.spec.label}`);
  return buildAcpRunner(ctx, matched.acpAgent, requestedModel, clean);
}
