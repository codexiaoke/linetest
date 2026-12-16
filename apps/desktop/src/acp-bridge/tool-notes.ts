import { BatchNarration, SingleNarration, TICKS_PER_SECOND } from '@linetest/contracts';
import { publicToolError, publicToolField } from './tool-output.js';

const HARD_CODES = new Set([
  'overflow',
  'text_truncated',
  'outside_safe_area',
  'overlap',
  'face_occluded',
  'text_occluded',
  'media_decode_failed',
  'compile_failed',
  'smoke_failed',
  'smoke_test_failed',
]);

const ADVICE_CODES = new Set([
  'small_text',
  'font_too_small',
  'text_overflow',
  'empty_opening',
  'edge_crowded',
  'static',
  'no_transition',
]);

function publicLabel(text: string, clean: (value: string) => string): string {
  const cleaned = clean(text);
  const field = publicToolField('', cleaned);
  if (typeof field === 'string' && field !== cleaned) return field;
  return publicToolError(new Error(cleaned)) === cleaned ? cleaned : '已隐藏本地路径';
}

/** 以音频采样时长为分母。词表可能把多个汉字合成一个词，标点、空白和强调符不计入字数。 */
function measuredRate(id: string, ticks: number, words: readonly { text: string }[]): string {
  const count = words.reduce((n, word) => n + (word.text.match(/[\p{L}\p{N}]/gu)?.length ?? 0), 0);
  if (!ticks || !count) return '';
  const seconds = ticks / TICKS_PER_SECOND;
  return `${id} ${seconds.toFixed(2)}s（${count}字，${(count / seconds).toFixed(1)}字/秒）`;
}

/**
 * 供内置导演与外部 ACP 桥共用的实测时长与语速摘要。
 * 秒数只供导演对照目标，剪辑仍用整数刻度；单句只报客观实测读数，避免把固定提示误读为超时报错。
 */
export function buildTimingNote(
  data: Record<string, unknown>,
  clean: (text: string) => string = (text) => text,
): string {
  const seconds = (ticks: number) => (ticks / TICKS_PER_SECOND).toFixed(3);
  if (typeof data.totalDurationTicks === 'number') {
    return `全片时长 ${seconds(data.totalDurationTicks)} 秒。\n`;
  }
  const label = (id: string) => publicLabel(id, clean);
  if (typeof data.durationTicks === 'number' && data.words && typeof data.clipId === 'string') {
    const words = SingleNarration.output.shape.words.parse(data.words);
    const summary = measuredRate(label(data.clipId), data.durationTicks, words ?? []);
    if (!summary) return '';
    const total =
      typeof data.workDurationTicks === 'number'
        ? `；全片当前 ${seconds(data.workDurationTicks)} 秒`
        : '';
    return `${summary}${total}。\n`;
  }
  if (!data.rangesByClip) return '';
  const ranges = BatchNarration.output.shape.rangesByClip.parse(data.rangesByClip) ?? {};
  const entries = Object.entries(ranges);
  if (!entries.length) return '';
  const words = BatchNarration.output.shape.wordsByClip.parse(data.wordsByClip);
  const durations = BatchNarration.output.shape.durationByClip.parse(data.durationByClip ?? {});
  const end = entries.reduce((last, [, range]) => Math.max(last, range.endTick), 0);
  const ticks = (id: string, range: { startTick: number; endTick: number }) =>
    durations[id] ?? range.endTick - range.startTick;
  const duration = entries.reduce((total, [id, range]) => total + ticks(id, range), 0);
  const rates = entries
    .map(([id, range]) => measuredRate(label(id), ticks(id, range), words?.[id] ?? []))
    .filter(Boolean)
    .join(' · ');
  return (
    `本批配音合计 ${seconds(duration)} 秒，最晚结束于 ${seconds(end)} 秒` +
    (rates ? `（${rates}）` : '') +
    '。铺画前请对照目标时长；如需缩时，请按实测字数与字/秒删减整句并只重配改动句，别用 trim_clip 裁掉语音。\n'
  );
}

function collectIssueCodes(items: unknown, hard: Set<string>, advice: Set<string>): void {
  if (!Array.isArray(items)) return;
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const code = String(item.kind ?? item.code ?? item.category ?? '');
    if (!code) continue;
    if (
      HARD_CODES.has(code) ||
      /^(?:custom_scene_)?(?:compile|smoke(?:_test)?)_(?:error|failed)$/iu.test(code) ||
      item.severity === 'error'
    ) {
      hard.add(code);
    } else if (ADVICE_CODES.has(code) || item.severity === 'warning') {
      advice.add(code);
    }
  }
}

/** 为外部 ACP 工具回执生成与内置导演一致的硬伤/建议摘要行，使两个通道看到相同的修复优先级。 */
export function buildQualityNote(output: Record<string, unknown>): string {
  const hard = new Set<string>();
  const advice = new Set<string>();
  collectIssueCodes(output.diagnostics, hard, advice);
  collectIssueCodes(output.issues, hard, advice);
  if (Array.isArray(output.frames)) {
    for (const frame of output.frames) {
      if (frame && typeof frame === 'object') {
        collectIssueCodes((frame as Record<string, unknown>).issues, hard, advice);
      }
    }
  }
  const lines: string[] = [];
  if (hard.size) {
    lines.push(
      `需修复问题：${[...hard].join('、')}（请通过新修改卡修复，尊重定稿锁，不要撤销已接受卡；无法修复时如实说明）`,
    );
  }
  if (advice.size) {
    lines.push(`可选建议（无需强制修改）：${[...advice].join('、')}`);
  }
  return lines.length ? '\n' + lines.join('\n') : '';
}
