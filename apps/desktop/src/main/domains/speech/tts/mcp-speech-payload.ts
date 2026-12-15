import { TICKS_PER_SECOND, type NarrationWord } from '@linetest/contracts';

function readTextBlock(item: unknown): string | undefined {
  if (!item || typeof item !== 'object') return undefined;
  const entry = item as { type?: unknown; text?: unknown };
  return entry.type === 'text' && typeof entry.text === 'string' ? entry.text : undefined;
}

function parseJsonObjectFromContent(
  content: readonly unknown[],
): Record<string, unknown> | undefined {
  for (const item of content) {
    const text = readTextBlock(item);
    if (!text) continue;
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
    } catch {
      // 非 JSON 文本忽略，继续回退到预设 output_path。
    }
  }
  return undefined;
}

/** 从 MCP 工具返回中提取结构化载荷或文本 JSON；工具报错时抛出首条错误说明。 */
export function extractToolPayload(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') return {};
  const record = raw as Record<string, unknown>;
  const content = Array.isArray(record.content) ? record.content : [];
  if (record.isError === true) {
    const firstText = content.map(readTextBlock).find((text): text is string => Boolean(text));
    throw new Error(firstText || '本地 MCP 语音工具返回错误');
  }
  if (record.structuredContent && typeof record.structuredContent === 'object') {
    return record.structuredContent as Record<string, unknown>;
  }
  return parseJsonObjectFromContent(content) ?? {};
}

/** 将 MCP 语音工具返回的字幕或句段时间戳换算为单调递增的整数刻度词表。 */
export function parseTimedWords(payload: Record<string, unknown>): NarrationWord[] {
  const rawList = Array.isArray(payload.subtitle_cues)
    ? payload.subtitle_cues
    : Array.isArray(payload.sentences)
      ? payload.sentences
      : [];
  let cursor = 0;
  const words: NarrationWord[] = [];
  for (const [index, item] of rawList.entries()) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const text = typeof entry.text === 'string' ? entry.text.trim() : '';
    const start =
      typeof entry.start === 'number' && Number.isFinite(entry.start) ? entry.start : -1;
    const end = typeof entry.end === 'number' && Number.isFinite(entry.end) ? entry.end : -1;
    if (!text || start < 0 || end <= start) continue;
    const startTick = Math.max(cursor, Math.round(start * TICKS_PER_SECOND));
    const endTick = Math.max(startTick + 1, Math.round(end * TICKS_PER_SECOND));
    cursor = endTick;
    words.push({ id: 'mcp-' + index, text, startTick, endTick });
  }
  return words;
}
