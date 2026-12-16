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

/** 图片在首次请求可见。只保留最后一条助手消息之后的本批用户图或工具图。 */
export function modelMessages(messages: Message[], tools: DirectorTool[]) {
  const last = messages.findLastIndex((m) => m.role === 'assistant');
  return messages.map((message, i): Message => {
    if (i === 0 && message.role === 'system') return { ...message, toolsAdded: tools };
    if (i > last || message.role === 'assistant' || typeof message.content === 'string')
      return message;
    return {
      ...message,
      content: message.content.map((block) =>
        block.type === 'image' ? { type: 'text' as const, text: placeholder } : block,
      ),
    };
  });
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

function plain(m: Message) {
  if (typeof m.content === 'string') return m.content;
  return m.content
    .map((c) => {
      if (c.type === 'text') return c.text;
      if (c.type === 'toolCall') return c.name + ' ' + JSON.stringify(c.arguments);
      return '';
    })
    .join(' ');
}

const summaryTag = '<video-production-summary>';
function summarize(history: Message[], budget: number) {
  const goals: string[] = [];
  const cards = new Set<string>();
  const locks = new Set<string>();
  const assets = new Set<string>();
  for (const m of history) {
    const line = plain(m);
    if (m.role === 'user') {
      const goal = line.startsWith(summaryTag) ? line.split('创作目标 ')[1]?.split('\n')[0] : line;
      if (goal) goals.push(goal.slice(0, 600));
    }
    for (const match of line.matchAll(
      /"(cardId|shortId|assetId|assetIds|locked|locks|lockedClipIds|clipId|takeId|fileName|status)"\s*:\s*("[^"]*"|\[[^\]]*\]|true|false|\{[^}]*\})/gu,
    )) {
      const group = match[1]?.startsWith('asset')
        ? assets
        : /lock/i.test(match[1] ?? '')
          ? locks
          : cards;
      group.add(match[0].slice(0, 200));
    }
    if (line.includes('<work-state-delta>'))
      locks.add(line.split('<work-state-delta>').at(-1)?.slice(0, 400) ?? '');
  }
  const limit = Math.max(48, Math.floor(budget / 5));
  const recent = (values: Set<string>) => [...values].join(' ').slice(-limit);
  return [
    summaryTag,
    '创作目标 ' + (goals[0] ?? '').slice(0, limit),
    '近期要求 ' + goals.slice(1).join('\n').slice(-limit),
    '修改卡和片段 ' + recent(cards),
    '定稿锁和作品状态 ' + recent(locks),
    '素材 ID ' + recent(assets),
    '</video-production-summary>',
  ].join('\n');
}

// 短会话优先保留最近完整用户轮次。单轮连续执行大量工具时，也允许从助手消息开始保留完整调用批次。
function recentStart(history: Message[], budget: number, manual: boolean) {
  let cut = history.length;
  let turns = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i];
    if (!message) continue;
    budget -= JSON.stringify(message, stripPayload).length;
    if (budget < 0 && cut < history.length) break;
    if (message.role === 'toolResult') continue;
    if (message.role === 'user') turns++;
    if (i === 0 || (manual && turns > 2)) break;
    cut = i;
  }
  return cut;
}

/** 压缩只移除较早的完整轮次或工具批次，防止产生孤立的 toolResult。
 * 最新一批大回执按文本预算裁剪，保留调用关联与尚未检视的图片。 */
function boundRecent(messages: Message[], budget: number): Message[] {
  const tools = messages.filter((m) => m.role === 'toolResult');
  const limit = Math.max(256, Math.floor(budget / Math.max(1, tools.length)));
  return messages.map((m) => {
    if (m.role !== 'toolResult') return m;
    let left = limit;
    const content = m.content.map((c) => {
      if (c.type === 'image') return c;
      const text = c.text.slice(0, left);
      left -= text.length;
      return text.length === c.text.length
        ? c
        : { type: 'text' as const, text: text + '…（历史回执已压缩，可按 ID 重新查询）' };
    });
    return { ...m, content };
  });
}
const MAX_AUTO_COMPACT_TOKENS = 320_000;
const MAX_COMPACT_TARGET_TOKENS = 160_000;

/** 按中英文混合密度估算文本 token（非 ASCII ~1.5 字/token，ASCII/代码 ~3.6 字/token）。 */
function estimateTextTokens(text: string): number {
  let nonAscii = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) nonAscii++;
  }
  return Math.ceil((text.length - nonAscii) / 3.6 + nonAscii * 0.65);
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

export function compactMessages(messages: Message[], contextWindow: number, manual = false) {
  const history = messages.filter((m) => m.role !== 'system');
  const prefix = messages.filter((m) => m.role === 'system');
  const target = Math.min(Math.floor(contextWindow * 0.45), MAX_COMPACT_TARGET_TOKENS);
  const summaryBudget = Math.min(6000, Math.floor(target / 2));
  const budget = Math.max(
    0,
    Math.floor(target * 2.2) - summaryBudget - JSON.stringify(prefix).length,
  );
  const cut = recentStart(history, budget, manual);
  if (cut === history.length && !manual) return;
  const summary = summarize(history.slice(0, cut), summaryBudget);
  const recent = boundRecent(history.slice(cut), budget);
  return { summary, messages: [...prefix, userText(summary), ...recent] };
}

/** 已有厂商上报的精确用量时，只叠加其后新增消息的增量，避免粗糙估算虚高导致提前反复压缩。 */
export function needsCompaction(messages: Message[], contextWindow: number, used: number) {
  const limit = Math.min(Math.floor(contextWindow * 0.75), MAX_AUTO_COMPACT_TOKENS);
  if (used > 0) {
    const lastAssistant = messages.findLastIndex((m) => m.role === 'assistant');
    const delta =
      lastAssistant >= 0 ? estimateMessagesTokens(messages.slice(lastAssistant + 1)) : 0;
    return used + delta >= limit;
  }
  return estimateMessagesTokens(messages) >= limit;
}
