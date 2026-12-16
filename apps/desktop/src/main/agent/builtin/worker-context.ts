import type { Message, UserMessage } from '@earendil-works/pi-ai';
import { z } from 'zod';
import type { DirectorTool } from '../runtime/tool-content.js';

const placeholder =
  '[历史图片引用：已于前序步骤检视，如需重新查看请再次调用 preview 或 inspect_asset]';
const text = z.object({
  type: z.literal('text'),
  text: z.string(),
  textSignature: z.string().optional(),
});
const timestamp = z.number();
const count = z.number().nonnegative();
const usage = z.object({
  input: count,
  output: count,
  cacheRead: count,
  cacheWrite: count,
  totalTokens: count,
  cost: z.object({
    input: count,
    output: count,
    cacheRead: count,
    cacheWrite: count,
    total: count,
  }),
});

/** 以可重放字段白名单隔离 SDK 诊断、原始响应、工具 details 与系统消息。系统前缀始终由宿主重新提供。 */
export const TranscriptSchema = z.array(
  z.discriminatedUnion('role', [
    z.object({ role: z.literal('user'), content: z.union([z.string(), z.array(text)]), timestamp }),
    z.object({
      role: z.literal('toolResult'),
      toolCallId: z.string(),
      toolName: z.string(),
      content: z.array(text),
      isError: z.boolean(),
      timestamp,
    }),
    z.object({
      role: z.literal('assistant'),
      api: z.string(),
      provider: z.string(),
      model: z.string(),
      timestamp,
      usage,
      stopReason: z.enum(['stop', 'length', 'toolUse']),
      content: z.array(
        z.discriminatedUnion('type', [
          text,
          z.object({
            type: z.literal('thinking'),
            thinking: z.string(),
            thinkingSignature: z.string().optional(),
            redacted: z.boolean().optional(),
          }),
          z.object({
            type: z.literal('toolCall'),
            id: z.string(),
            name: z.string(),
            arguments: z.record(z.string(), z.json()),
            thoughtSignature: z.string().optional(),
          }),
        ]),
      ),
    }),
  ]),
);

export function restoreTranscript(entries: unknown): Message[] {
  return TranscriptSchema.parse(entries) as Message[];
}

/** 保持内存消息历史严格追加以维持 Prompt Cache 前缀稳定；图片仅在快照落盘与上下文压缩时清理。 */
export function modelMessages(messages: Message[], tools: DirectorTool[]): Message[] {
  return messages.map((message, index): Message =>
    index === 0 && message.role === 'system' ? { ...message, toolsAdded: tools } : message,
  );
}

function stripPayload(key: string, item: unknown) {
  if (item && typeof item === 'object') {
    const image = 'type' in item && item.type === 'image';
    const binary =
      'data' in item && 'mimeType' in item && String(item.mimeType).startsWith('image/');
    if (image || binary) return { type: 'text', text: placeholder };
  }
  if (typeof item !== 'string') return item;
  if (/^\s*data:image\//iu.test(item) || /^(?:b64_json|base64)$/iu.test(key)) return placeholder;
  return item.replace(/data:image\/[\w.+-]+;base64,[\w+/=]+/giu, placeholder);
}

/** 状态快照只保存完成的消息。中断时不持久化厂商错误，未配对工具调用也不会在恢复时重放。 */
export function snapshot(messages: Message[]): z.JSONType[] {
  const history = messages.filter(
    (m) =>
      m.role !== 'system' &&
      (m.role !== 'assistant' || ['stop', 'length', 'toolUse'].includes(m.stopReason)),
  );
  const entries = TranscriptSchema.parse(JSON.parse(JSON.stringify(history, stripPayload)));
  const matched = new Set<string>();
  for (const entry of entries.toReversed()) {
    if (entry.role === 'toolResult') matched.add(entry.toolCallId);
    if (entry.role === 'assistant')
      entry.content = entry.content.filter((c) => c.type !== 'toolCall' || matched.delete(c.id));
  }
  return z.array(z.json()).parse(entries.filter((e) => e.role !== 'assistant' || e.content.length));
}

export function userText(content: string): UserMessage {
  return { role: 'user', content, timestamp: Date.now() };
}

export function plainMessageText(message: Message): string {
  if (typeof message.content === 'string') return message.content;
  return message.content
    .map((block) => {
      if (block.type === 'text') return block.text;
      if (block.type === 'toolCall') return `${block.name} ${JSON.stringify(block.arguments)}`;
      if (block.type === 'image') return placeholder;
      return '';
    })
    .filter(Boolean)
    .join(' ');
}

export const SUMMARY_OPEN_TAG = '<video-production-summary>';
export const SUMMARY_CLOSE_TAG = '</video-production-summary>';

function collectRuleEntities(
  line: string,
  buckets: { cards: Set<string>; locks: Set<string>; assets: Set<string> },
) {
  for (const match of line.matchAll(
    /"(cardId|shortId|assetId|assetIds|locked|locks|lockedClipIds|clipId|takeId|fileName|status)"\s*:\s*("[^"]*"|\[[^\]]*\]|true|false|\{[^}]*\})/gu,
  )) {
    const key = match[1] ?? '';
    const group = key.startsWith('asset')
      ? buckets.assets
      : /lock/i.test(key)
        ? buckets.locks
        : buckets.cards;
    group.add(match[0].slice(0, 200));
  }
  if (line.includes('<work-state-delta>')) {
    buckets.locks.add(line.split('<work-state-delta>').at(-1)?.slice(0, 400) ?? '');
  }
}

/** 规则降级摘要：仅在 LLM 结构化摘要不可用或超时/截断时兜底，保留关键目标与实体 ID。 */
function ruleSummarize(history: Message[], maxChars: number): string {
  const goals: string[] = [];
  const buckets = { cards: new Set<string>(), locks: new Set<string>(), assets: new Set<string>() };
  for (const message of history) {
    const line = plainMessageText(message);
    if (message.role === 'user') {
      const goal = line.startsWith(SUMMARY_OPEN_TAG)
        ? line.split('创作目标')[1]?.split('\n')[0]?.trim()
        : line;
      if (goal) goals.push(goal.slice(0, 800));
    }
    collectRuleEntities(line, buckets);
  }
  const limit = Math.max(96, Math.floor(maxChars / 5));
  const recent = (values: Set<string>) => [...values].join(' ').slice(-limit);
  return [
    SUMMARY_OPEN_TAG,
    '创作目标 ' + (goals[0] ?? '').slice(0, limit),
    '近期要求 ' + goals.slice(1).join('\n').slice(-limit),
    '修改卡和片段 ' + recent(buckets.cards),
    '定稿锁和作品状态 ' + recent(buckets.locks),
    '素材 ID ' + recent(buckets.assets),
    SUMMARY_CLOSE_TAG,
  ].join('\n');
}

/** 按模型真实上下文窗口计算自动压缩阈值：预留 5% 输出与摘要余量（下限 16k、上限 64k），小窗口按 85%。 */
export function compactionLimit(contextWindow: number): number {
  if (contextWindow <= 32_768) return Math.floor(contextWindow * 0.85);
  const reserve = Math.max(16_384, Math.min(65_536, Math.floor(contextWindow * 0.05)));
  return Math.max(1, contextWindow - reserve);
}

/** 返回当前模型上下文窗口对应的自动压缩触发占比（0–1）。 */
export function compactionRatio(contextWindow: number): number {
  return compactionLimit(contextWindow) / contextWindow;
}

/** 压缩后保留近期对话的 token 预算（默认 32k，小窗口不超过 35%）。 */
export function keepRecentTokens(contextWindow: number): number {
  return Math.max(512, Math.min(32_000, Math.floor(contextWindow * 0.35)));
}

/** 按中英文混合密度估算文本 token（非 ASCII ~1.5 字/token，ASCII/代码 ~3.6 字/token）。 */
export function estimateTextTokens(value: string): number {
  let nonAscii = 0;
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 0x7f) nonAscii++;
  }
  return Math.ceil((value.length - nonAscii) / 3.6 + nonAscii * 0.65);
}

function estimateBlockTokens(block: unknown): number {
  if (!block || typeof block !== 'object') return 0;
  const typed = block as {
    type?: string;
    text?: string;
    thinking?: string;
    name?: string;
    arguments?: unknown;
  };
  if (typed.type === 'image') return 1000;
  if (typed.type === 'text' && typeof typed.text === 'string')
    return estimateTextTokens(typed.text);
  if (typed.type === 'thinking' && typeof typed.thinking === 'string')
    return estimateTextTokens(typed.thinking);
  if (typed.type === 'toolCall')
    return estimateTextTokens((typed.name ?? '') + JSON.stringify(typed.arguments ?? {}));
  return 0;
}

/** 忽略签名字段与 JSON 格式化膨胀，按内容块估算消息集合的 token 体量。 */
export function estimateMessagesTokens(messages: readonly Message[]): number {
  let total = 0;
  for (const message of messages) {
    total += 8;
    if (typeof message.content === 'string') {
      total += estimateTextTokens(message.content);
      continue;
    }
    if (Array.isArray(message.content)) {
      for (const block of message.content) total += estimateBlockTokens(block);
    }
  }
  return total;
}

// 全链路统一按 token 预算切分保留区，优先保留最近完整用户轮次或完整工具批次，避免孤立 toolResult。
function recentStart(history: Message[], keepTokens: number, manual: boolean): number {
  let cut = history.length;
  let turns = 0;
  let remaining = keepTokens;
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i];
    if (!message) continue;
    remaining -= estimateMessagesTokens([message]);
    if (remaining < 0 && cut < history.length) break;
    if (message.role === 'toolResult') continue;
    if (message.role === 'user') turns++;
    if (i === 0 || (manual && turns > 2)) break;
    cut = i;
  }
  return cut;
}

/** 压缩时清理已被助手检视过的旧图片；不截断正常近期回执，仅对单条超过整个保留预算的巨型回执兜底裁剪。 */
function finalizeRecent(messages: Message[], keepTokens: number): Message[] {
  const lastAssistant = messages.findLastIndex((m) => m.role === 'assistant');
  const maxSingleChars = Math.max(512, Math.floor(keepTokens * 1.4));
  return messages.map((message, index): Message => {
    if (
      message.role === 'assistant' ||
      message.role === 'system' ||
      typeof message.content === 'string'
    )
      return message;
    const stripImages = index < lastAssistant;
    const oversized =
      message.role === 'toolResult' && estimateMessagesTokens([message]) > keepTokens;
    if (!stripImages && !oversized) return message;
    let left = maxSingleChars;
    const content = message.content.map((block) => {
      if (block.type === 'image') {
        return stripImages ? { type: 'text' as const, text: placeholder } : block;
      }
      if (!oversized) return block;
      const sliced = block.text.slice(0, Math.max(0, left));
      left -= sliced.length;
      return sliced.length === block.text.length
        ? block
        : { type: 'text' as const, text: sliced + '…（单条超大回执已裁剪，可按 ID 重新查询）' };
    });
    return { ...message, content };
  });
}

export interface CompactionPlan {
  prefix: Message[];
  discarded: Message[];
  recent: Message[];
  previousSummary?: string | undefined;
  fallbackSummary: string;
}

/** 切分历史为待摘要区与保留区，供 LLM 增量摘要与同步降级压缩共用同一边界。 */
export function planCompaction(
  messages: Message[],
  contextWindow: number,
  manual = false,
): CompactionPlan | undefined {
  const history = messages.filter((m) => m.role !== 'system');
  const prefix = messages.filter((m) => m.role === 'system');
  const keepTokens = keepRecentTokens(contextWindow);
  const cut = recentStart(history, keepTokens, manual);
  if (cut === history.length && !manual) return;
  const rawDiscarded = history.slice(0, cut);
  const firstText = rawDiscarded[0]?.role === 'user' ? plainMessageText(rawDiscarded[0]) : '';
  const hasPrevious = firstText.startsWith(SUMMARY_OPEN_TAG);
  const previousSummary = hasPrevious ? firstText : undefined;
  const discarded = hasPrevious ? rawDiscarded.slice(1) : rawDiscarded;
  const recent = finalizeRecent(history.slice(cut), keepTokens);
  const fallbackBudget = Math.min(8000, Math.max(1200, Math.floor(keepTokens * 1.5)));
  const fallbackSummary = ruleSummarize(rawDiscarded, fallbackBudget);
  return { prefix, discarded, recent, previousSummary, fallbackSummary };
}

export function applyCompactionPlan(plan: CompactionPlan, summary: string) {
  return { summary, messages: [...plan.prefix, userText(summary), ...plan.recent] };
}

/** 同步降级压缩入口（用于无模型配置或测试夹具）；线上回合优先经 worker-summary 生成 LLM 结构化摘要。 */
export function compactMessages(messages: Message[], contextWindow: number, manual = false) {
  const plan = planCompaction(messages, contextWindow, manual);
  if (!plan) return;
  return applyCompactionPlan(plan, plan.fallbackSummary);
}

/** 已有厂商上报的精确用量时，只叠加其后新增消息的增量，避免粗糙估算虚高导致提前反复压缩。 */
export function needsCompaction(messages: Message[], contextWindow: number, used: number) {
  const limit = compactionLimit(contextWindow);
  if (used > 0) {
    const lastAssistant = messages.findLastIndex((m) => m.role === 'assistant');
    const delta =
      lastAssistant >= 0 ? estimateMessagesTokens(messages.slice(lastAssistant + 1)) : 0;
    return used + delta >= limit;
  }
  return estimateMessagesTokens(messages) >= limit;
}
