import type { Message } from '@earendil-works/pi-ai';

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
