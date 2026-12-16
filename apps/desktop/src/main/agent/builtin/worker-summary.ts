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

const SUMMARY_MAX_TOKENS = 4000;
const SUMMARY_TIMEOUT_MS = 60_000;

const SUMMARY_SYSTEM_PROMPT = `你是视频创作导演会话的上下文交接整理员。你只做结构化交接摘要，不执行任务、不编造未出现过的 ID 或状态。
严格输出中文并包裹在 ${SUMMARY_OPEN_TAG} 与 ${SUMMARY_CLOSE_TAG} 标签内，包含以下 6 个固定小节：
## 创作目标
（用户的原始核心诉求与主题）
## 约束与偏好
（画幅比例、时长、风格、配音音色、用户插话或明确禁止事项）
## 制作进度
- 已完成：（已落地且通过检查的场景/配音/修改卡，务必保留精确的 clipId、takeId、cardId、assetId、时间范围）
- 进行中：（当前正在制作的环节）
- 阻塞项：（尚未解决的排版/编译/限流/用户澄清问题）
## 关键决策
（已采纳或放弃的方案、定稿锁 lockedClipIds、审校结论）
## 下一步
（接手后应立即执行的动作顺序）
## 关键上下文
（必须原样保留的文件名、素材 ID、模板 ID、错误码与精确数值）`;

function formatRole(role: Message['role']): string {
  if (role === 'user') return '用户';
  if (role === 'assistant') return '导演';
  if (role === 'toolResult') return '工具回执';
  return '系统';
}

/** 将待归档消息压缩为紧凑对话文本，控制输入不超过模型摘要预算。 */
function serializeDiscarded(messages: readonly Message[], maxInputTokens: number): string {
  const chunks: string[] = [];
  let usedTokens = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!message) continue;
    const raw = plainMessageText(message).trim();
    if (!raw) continue;
    const body = raw.length > 4000 ? `${raw.slice(0, 3800)}…（已略）` : raw;
    const line = `[${formatRole(message.role)}] ${body}`;
    const tokens = estimateTextTokens(line);
    if (usedTokens + tokens > maxInputTokens && chunks.length > 0) break;
    chunks.push(line);
    usedTokens += tokens;
  }
  return chunks.reverse().join('\n');
}

function buildSummaryPrompt(plan: CompactionPlan, contextWindow: number): string {
  const maxInputTokens = Math.max(4000, Math.min(120_000, contextWindow - 12_000));
  const serialized = serializeDiscarded(plan.discarded, maxInputTokens);
  if (plan.previousSummary) {
    return [
      '以下是此前已经生成的交接摘要，请将后续新增对话增量合并进去：',
      '1. 将已完成事项从「进行中」移到「已完成」，更新最新进度与下一步；',
      '2. 保留仍有效的约束、定稿锁、clipId/takeId/cardId/assetId 与关键决策；',
      '3. 删除已过时的临时报错。',
      '',
      '【已有摘要】',
      plan.previousSummary,
      '',
      '【新增待归档对话】',
      serialized || '（无新增对话，请整理精简已有摘要）',
    ].join('\n');
  }
  return ['请将以下较早的导演创作对话整理为结构化交接摘要：', '', serialized].join('\n');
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

async function generateLlmSummary(options: {
  plan: CompactionPlan;
  selected: Target;
  apiKey: string;
  signal?: AbortSignal | undefined;
}): Promise<string | undefined> {
  const { plan, selected, apiKey, signal } = options;
  if (!plan.discarded.length && !plan.previousSummary) return undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SUMMARY_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  try {
    const prompt = buildSummaryPrompt(plan, selected.model.contextWindow);
    const context = normalizeContext({
      systemPrompt: SUMMARY_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: prompt, timestamp: Date.now() }],
    });
    // 省略 reasoning 即关闭思考链，避免摘要请求浪费推理 token 或超时。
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
    if (result.stopReason !== 'stop') return undefined;
    const text = result.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n');
    return normalizeSummaryOutput(text);
  } catch {
    return undefined;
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

/** 执行上下文压缩：优先使用当前主模型生成六段式增量交接摘要，失败或截断时安全降级为规则摘要。 */
export async function compactWithSummary(options: CompactWithSummaryOptions) {
  const { messages, contextWindow, manual = false, selected, apiKey, signal } = options;
  const plan = planCompaction(messages, contextWindow, manual);
  if (!plan) return undefined;
  const llmSummary =
    selected && apiKey ? await generateLlmSummary({ plan, selected, apiKey, signal }) : undefined;
  return applyCompactionPlan(plan, llmSummary ?? plan.fallbackSummary);
}
