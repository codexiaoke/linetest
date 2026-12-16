import { normalizeContext, type Message } from '@earendil-works/pi-ai';
import {
  SUMMARY_CLOSE_TAG,
  SUMMARY_OPEN_TAG,
  applyCompactionPlan,
  estimateTextTokens,
  plainMessageText,
  planCompaction,
  type CompactionPlan,
} from './worker-context.js';
import { networkFetch, type Target } from './worker-models.js';

const SUMMARY_MAX_TOKENS = 8192;
const SUMMARY_TIMEOUT_MS = 60_000;
const MAX_MESSAGE_SNIPPET_CHARS = 2000;

export type CompactionFallbackReason =
  'no_config' | 'no_history' | 'truncated' | 'empty' | 'stream_error';

const SUMMARY_SYSTEM_PROMPT = `你是视频创作导演会话的上下文交接整理员。你只做简洁的结构化交接摘要，不执行任务、不编造未出现过的 ID 或状态。
严格要求：
1. 全文用中文精炼表达，总字数控制在 1200 字以内，严禁逐条罗列已废弃的历史试错草稿或复制长段 HTML 代码。
2. 对多次返修的场景，只保留最终生效的 clipId / takeId / cardId / assetId，旧试错版本用一句话概括迭代结论即可。
3. 严禁把技能文档手册里的示例素材 ID 误当成当前作品素材。
4. 必须包裹在 ${SUMMARY_OPEN_TAG} 与 ${SUMMARY_CLOSE_TAG} 标签内，包含以下 6 个固定二级标题：
## 创作目标
（用户的原始核心诉求与主题）
## 约束与偏好
（画幅比例、目标时长、视觉风格、配音要求、用户插话或明确禁止事项）
## 制作进度
- 已完成：（当前生效的场景/配音/修改卡，保留精确 clipId、当前 takeId、关键 cardId、时间范围）
- 进行中：（当前正在制作的环节）
- 阻塞项：（尚未解决的排版/编译/限流/用户澄清问题）
## 关键决策
（已采纳或放弃的方案、定稿锁 lockedClipIds、审校结论）
## 下一步
（接手后应立即执行的动作顺序）
## 关键上下文
（必须原样保留的当前文件名、真实素材 ID、模板 ID、错误码与精确数值）`;

function formatRole(role: Message['role']): string {
  if (role === 'user') return '用户';
  if (role === 'assistant') return '导演';
  if (role === 'toolResult') return '工具回执';
  return '系统';
}

/** 将待归档消息压缩为紧凑对话文本，跳过冗长技能手册全文并控制单条长度。 */
function serializeDiscarded(messages: readonly Message[], maxInputTokens: number): string {
  const chunks: string[] = [];
  let usedTokens = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!message) continue;
    if (message.role === 'toolResult' && message.toolName === 'read_skill') {
      const note = '[工具回执] 已读取制作规范手册（略）';
      chunks.push(note);
      usedTokens += estimateTextTokens(note);
      continue;
    }
    const raw = plainMessageText(message).trim();
    if (!raw) continue;
    const body =
      raw.length > MAX_MESSAGE_SNIPPET_CHARS
        ? `${raw.slice(0, MAX_MESSAGE_SNIPPET_CHARS - 200)}…（已略）`
        : raw;
    const line = `[${formatRole(message.role)}] ${body}`;
    const tokens = estimateTextTokens(line);
    if (usedTokens + tokens > maxInputTokens && chunks.length > 0) break;
    chunks.push(line);
    usedTokens += tokens;
  }
  return chunks.reverse().join('\n');
}

function buildSummaryPrompt(plan: CompactionPlan, contextWindow: number): string {
  const maxInputTokens = Math.max(4000, Math.min(80_000, contextWindow - 16_000));
  const serialized = serializeDiscarded(plan.discarded, maxInputTokens);
  if (plan.previousSummary) {
    return [
      '以下是此前已经生成的交接摘要，请将后续新增对话增量合并进去（保持总字数在 1200 字以内）：',
      '1. 将已完成事项从「进行中」移到「已完成」，更新最新进度与下一步；',
      '2. 保留仍有效的约束、定稿锁、当前 clipId/takeId/cardId/assetId 与关键决策；',
      '3. 删除已过时的临时报错与废弃试错 ID。',
      '',
      '【已有摘要】',
      plan.previousSummary,
      '',
      '【新增待归档对话】',
      serialized || '（无新增对话，请整理精简已有摘要）',
    ].join('\n');
  }
  return [
    '请将以下较早的导演创作对话整理为简洁的六段式交接摘要（总字数 ≤ 1200 字，不要罗列已废弃的历史草稿）：',
    '',
    serialized,
  ].join('\n');
}

function normalizeSummaryOutput(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const open = trimmed.indexOf(SUMMARY_OPEN_TAG);
  const close = trimmed.lastIndexOf(SUMMARY_CLOSE_TAG);
  if (open >= 0 && close > open) {
    return trimmed.slice(open, close + SUMMARY_CLOSE_TAG.length).trim();
  }
  return `${SUMMARY_OPEN_TAG}\n${trimmed}\n${SUMMARY_CLOSE_TAG}`;
}

type LlmSummaryResult =
  { ok: true; summary: string } | { ok: false; reason: CompactionFallbackReason };

async function generateLlmSummary(options: {
  plan: CompactionPlan;
  selected: Target;
  apiKey: string;
  signal?: AbortSignal | undefined;
}): Promise<LlmSummaryResult> {
  const { plan, selected, apiKey, signal } = options;
  if (!plan.discarded.length && !plan.previousSummary) return { ok: false, reason: 'no_history' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SUMMARY_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  try {
    const prompt = buildSummaryPrompt(plan, selected.model.contextWindow);
    const context = normalizeContext({
      systemPrompt: SUMMARY_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: prompt, timestamp: Date.now() }],
    });
    // 省略 reasoning 即关闭思考链；预算给足 8192 token 避免多幕会话摘要被 length 截断。
    const result = await selected.api
      .streamSimple(selected.model, context, {
        apiKey,
        env: {},
        signal: combined,
        fetch: networkFetch(combined),
        maxTokens: SUMMARY_MAX_TOKENS,
        maxRetries: 0,
        timeoutMs: SUMMARY_TIMEOUT_MS,
      })
      .result();
    // 对齐 Pi 保护：仅接受正常完整结束（stopReason === 'stop'）的摘要，绝不写入半截截断文本。
    if (result.stopReason === 'length') return { ok: false, reason: 'truncated' };
    if (result.stopReason !== 'stop') return { ok: false, reason: 'stream_error' };
    const text = result.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n');
    const summary = normalizeSummaryOutput(text);
    return summary ? { ok: true, summary } : { ok: false, reason: 'empty' };
  } catch {
    return { ok: false, reason: 'stream_error' };
  } finally {
    clearTimeout(timer);
  }
}

export interface CompactWithSummaryOptions {
  messages: Message[];
  contextWindow: number;
  manual?: boolean;
  selected?: Target | undefined;
  apiKey?: string | undefined;
  signal?: AbortSignal | undefined;
}

/** 执行上下文压缩：优先使用当前主模型生成六段式增量交接摘要，失败或截断时安全降级并回传受控原因。 */
export async function compactWithSummary(options: CompactWithSummaryOptions) {
  const { messages, contextWindow, manual = false, selected, apiKey, signal } = options;
  const plan = planCompaction(messages, contextWindow, manual);
  if (!plan) return undefined;
  if (!selected || !apiKey) {
    return {
      ...applyCompactionPlan(plan, plan.fallbackSummary),
      mode: 'fallback' as const,
      fallbackReason: 'no_config' as const,
    };
  }
  const llm = await generateLlmSummary({ plan, selected, apiKey, signal });
  if (llm.ok) {
    return { ...applyCompactionPlan(plan, llm.summary), mode: 'llm' as const };
  }
  return {
    ...applyCompactionPlan(plan, plan.fallbackSummary),
    mode: 'fallback' as const,
    fallbackReason: llm.reason,
  };
}
