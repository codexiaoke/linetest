import {
  TICKS_PER_SECOND,
  type ExportPreflightIssue,
  type ResolvedTimeline,
  type WorkDocument,
} from '@linetest/contracts';

/** 主画面轨空档审计结果：用于发现旁白播放期间或相邻主画之间漏铺画面的空白区间。 */
export interface MainTrackGap {
  readonly startTick: number;
  readonly endTick: number;
  readonly startSec: number;
  readonly endSec: number;
  readonly durationSec: number;
  readonly overlapsVoice: boolean;
}

interface TickSpan {
  start: number;
  end: number;
}

/** 旁白播放期间超过 0.25s 或相邻主画之间超过 0.50s 的空白区间视为异常空档。 */
const VOICE_OVERLAP_MIN_GAP_TICKS = Math.round(0.25 * TICKS_PER_SECOND);
const BETWEEN_MAIN_MIN_GAP_TICKS = Math.round(0.5 * TICKS_PER_SECOND);

function mergeSpans(raw: readonly TickSpan[]): TickSpan[] {
  const sorted = raw
    .filter((span) => span.end > span.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: TickSpan[] = [];
  for (const span of sorted) {
    const prev = merged.at(-1);
    if (prev && span.start <= prev.end) {
      if (span.end > prev.end) prev.end = span.end;
    } else {
      merged.push({ start: span.start, end: span.end });
    }
  }
  return merged;
}

function overlapTicks(a: TickSpan, spans: readonly TickSpan[]): number {
  let total = 0;
  for (const span of spans) {
    if (span.end <= a.start) continue;
    if (span.start >= a.end) break;
    total += Math.min(a.end, span.end) - Math.max(a.start, span.start);
  }
  return total;
}

function roundSec(ticks: number): number {
  return Math.round((ticks / TICKS_PER_SECOND) * 100) / 100;
}

function buildGap(
  startTick: number,
  endTick: number,
  betweenMain: boolean,
  voiceSpans: readonly TickSpan[],
): MainTrackGap | undefined {
  const durationTicks = endTick - startTick;
  if (durationTicks < VOICE_OVERLAP_MIN_GAP_TICKS) return undefined;
  const overlapsVoice =
    overlapTicks({ start: startTick, end: endTick }, voiceSpans) >= VOICE_OVERLAP_MIN_GAP_TICKS;
  if (!overlapsVoice && (!betweenMain || durationTicks < BETWEEN_MAIN_MIN_GAP_TICKS)) {
    return undefined;
  }
  return {
    startTick,
    endTick,
    startSec: roundSec(startTick),
    endSec: roundSec(endTick),
    durationSec: roundSec(durationTicks),
    overlapsVoice,
  };
}

/**
 * 扫描时间轴主画面轨的未覆盖空白区间：
 * 当已有主画面但旁白仍在播放的区间漏铺画面（≥ 0.25s）或相邻主画之间断档（≥ 0.50s）时返回告警，
 * 避免成片在带字幕时绕过纯黑帧检测而静默导出整段空白屏。
 */
export function findMainTrackGaps(work: WorkDocument, timeline: ResolvedTimeline): MainTrackGap[] {
  const trackKinds = new Map(work.tracks.map((t) => [t.id, t.kind]));
  const mainSpans = mergeSpans(
    timeline.clips
      .filter((c) => trackKinds.get(c.trackId) === 'main')
      .map((c) => ({ start: c.range.startTick, end: c.range.endTick })),
  );
  if (mainSpans.length === 0) return [];
  const voiceSpans = mergeSpans(
    timeline.clips
      .filter((c) => trackKinds.get(c.trackId) === 'voice')
      .map((c) => ({ start: c.range.startTick, end: c.range.endTick })),
  );
  const gaps: MainTrackGap[] = [];
  let cursor = 0;
  for (let i = 0; i < mainSpans.length; i++) {
    const span = mainSpans[i];
    if (!span) continue;
    if (span.start > cursor) {
      const gap = buildGap(cursor, span.start, i > 0, voiceSpans);
      if (gap) gaps.push(gap);
    }
    cursor = Math.max(cursor, span.end);
  }
  const voiceEnd = voiceSpans.at(-1)?.end ?? 0;
  if (voiceEnd > cursor) {
    const tailGap = buildGap(cursor, voiceEnd, false, voiceSpans);
    if (tailGap) gaps.push(tailGap);
  }
  return gaps;
}

/** 格式化面向导演与导出预检的主画面空档中文提示。 */
export function formatMainTrackGapMessage(gap: MainTrackGap): string {
  const span = `${gap.startSec.toFixed(1)}s–${gap.endSec.toFixed(1)}s`;
  const dur = `${gap.durationSec.toFixed(1)} 秒`;
  return gap.overlapsVoice
    ? `主画面轨在 ${span} 存在 ${dur}空档（期间旁白仍在播放），成片该段将出现空白画面，请补齐主画面或延展相邻片段`
    : `主画面轨在 ${span} 存在 ${dur}空档，相邻片段未衔接，请补齐主画面或闭合空隙`;
}

/** 导出预检主画面空档审计：输出 layout 级告警，避免误拦用户有意的纯黑留白同时强提醒导演修复。 */
export function auditMainTrackGaps(
  work: WorkDocument,
  timeline: ResolvedTimeline,
): ExportPreflightIssue[] {
  return findMainTrackGaps(work, timeline).map((gap) => ({
    severity: 'warning',
    category: 'layout',
    message: formatMainTrackGapMessage(gap),
  }));
}
