import { AutoEditBranches, BgmPresetIdSchema, TICKS_PER_SECOND } from '@linetest/contracts';
import { z } from 'zod';

type PlainRecord = Record<string, unknown>;

const musicSegment = AutoEditBranches.audio_package.input.shape.bgmSegments.unwrap().element;
const musicSegmentsInput = z.looseObject({
  kind: z.literal('audio_package'),
  bgmSegments: z.array(musicSegment).min(2).max(16),
});

const BGM_HOIST_KEYS = [
  'trackId',
  'loopToEnd',
  'gainDb',
  'fadeInTicks',
  'fadeOutTicks',
  'fadeInSec',
  'fadeOutSec',
] as const;

export function isPlainRecord(value: unknown): value is PlainRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function secondsToTicks(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return undefined;
  return Math.round(raw * TICKS_PER_SECOND);
}

/** 仅缩短前段的尾部（≤ 0.2s 接缝微重叠）。包含、同起点、大幅交叠和无效区间仍交给正式契约拒绝。 */
export function alignMusicOverlap(args: unknown): { args: unknown; note: string } | undefined {
  const parsed = musicSegmentsInput.safeParse(args);
  if (!parsed.success) return undefined;
  const sorted = parsed.data.bgmSegments.toSorted((a, b) => a.startTick - b.startTick);
  const adjustments: string[] = [];
  for (const [i, part] of sorted.entries()) {
    const previous = sorted[i - 1];
    if (!previous || previous.endTick <= part.startTick) continue;
    if (
      previous.startTick === part.startTick ||
      previous.endTick >= part.endTick ||
      previous.endTick - part.startTick > TICKS_PER_SECOND / 5
    ) {
      return undefined;
    }
    adjustments.push(`${previous.endTick} → ${part.startTick}`);
    previous.endTick = part.startTick;
  }
  if (!adjustments.length) return undefined;
  return { args: parsed.data, note: '已对齐底乐接缝，前段 endTick ' + adjustments.join('、') };
}

function normalizeFadeSeconds(target: PlainRecord): PlainRecord {
  const next = { ...target };
  const fadeIn = secondsToTicks(next.fadeInSec);
  if (fadeIn !== undefined && next.fadeInTicks === undefined) {
    next.fadeInTicks = fadeIn;
    delete next.fadeInSec;
  }
  const fadeOut = secondsToTicks(next.fadeOutSec);
  if (fadeOut !== undefined && next.fadeOutTicks === undefined) {
    next.fadeOutTicks = fadeOut;
    delete next.fadeOutSec;
  }
  return next;
}

function resolveBgmObject(raw: unknown): PlainRecord | undefined {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    return BgmPresetIdSchema.safeParse(trimmed).success
      ? { presetId: trimmed }
      : { assetId: trimmed };
  }
  return isPlainRecord(raw) ? { ...raw } : undefined;
}

function hoistBgmFields(cleaned: PlainRecord, bgm: PlainRecord): void {
  for (const key of BGM_HOIST_KEYS) {
    if (cleaned[key] !== undefined && bgm[key] === undefined) {
      bgm[key] = cleaned[key];
      delete cleaned[key];
    }
  }
}

function extractBgmRange(bgm: PlainRecord) {
  const rest = { ...bgm };
  const startTick =
    typeof rest.startTick === 'number' ? rest.startTick : secondsToTicks(rest.startSec);
  const endTick = typeof rest.endTick === 'number' ? rest.endTick : secondsToTicks(rest.endSec);
  const durationTicks =
    typeof rest.durationTicks === 'number' ? rest.durationTicks : secondsToTicks(rest.durationSec);
  for (const key of [
    'startTick',
    'endTick',
    'durationTicks',
    'startSec',
    'endSec',
    'durationSec',
  ]) {
    if (key in rest) delete rest[key];
  }
  return { rest, startTick, endTick, durationTicks };
}

function convertBgmToSegment(
  cleaned: PlainRecord,
  rest: PlainRecord,
  bounds: {
    startTick: number | undefined;
    endTick: number | undefined;
    durationTicks: number | undefined;
  },
): boolean {
  if (cleaned.bgmSegments !== undefined) return false;
  const segStart = bounds.startTick ?? 0;
  const segEnd =
    bounds.endTick ??
    (bounds.durationTicks !== undefined ? segStart + bounds.durationTicks : undefined);
  if (segEnd === undefined || segEnd <= segStart) return false;
  const loop = typeof rest.loopToEnd === 'boolean' ? rest.loopToEnd : true;
  delete rest.loopToEnd;
  delete cleaned.bgm;
  cleaned.bgmSegments = [{ ...rest, startTick: segStart, endTick: segEnd, loop }];
  return true;
}

function normalizeTopLevelBgm(cleaned: PlainRecord): void {
  const bgm = resolveBgmObject(cleaned.bgm);
  if (!bgm) return;
  hoistBgmFields(cleaned, bgm);
  const withFades = normalizeFadeSeconds(bgm);
  const { rest, startTick, endTick, durationTicks } = extractBgmRange(withFades);
  const hasExplicitRange = startTick !== undefined || endTick !== undefined;
  const hasDurationOnly = !hasExplicitRange && durationTicks !== undefined;
  if (hasDurationOnly && rest.loopToEnd !== false) {
    cleaned.bgm = rest;
    return;
  }
  if (
    (hasExplicitRange || hasDurationOnly) &&
    convertBgmToSegment(cleaned, rest, { startTick, endTick, durationTicks })
  ) {
    return;
  }
  cleaned.bgm = withFades;
}

function normalizeBgmSegments(cleaned: PlainRecord): void {
  if (!Array.isArray(cleaned.bgmSegments)) return;
  cleaned.bgmSegments = cleaned.bgmSegments.map((item) => {
    if (!isPlainRecord(item)) return item;
    const next = normalizeFadeSeconds(item);
    const start = secondsToTicks(next.startSec);
    if (start !== undefined && next.startTick === undefined) {
      next.startTick = start;
      delete next.startSec;
    }
    const end = secondsToTicks(next.endSec);
    if (end !== undefined && next.endTick === undefined) {
      next.endTick = end;
      delete next.endSec;
    }
    if (typeof next.loopToEnd === 'boolean' && next.loop === undefined) {
      next.loop = next.loopToEnd;
      delete next.loopToEnd;
    }
    return next;
  });
}

function normalizeSfxItems(cleaned: PlainRecord): void {
  if (!Array.isArray(cleaned.sfx)) return;
  cleaned.sfx = cleaned.sfx.map((item) => {
    if (!isPlainRecord(item)) return item;
    const next = { ...item };
    if (typeof next.atTick === 'number' && next.startTick === undefined) {
      next.startTick = next.atTick;
      delete next.atTick;
    }
    const start = secondsToTicks(next.startSec);
    if (start !== undefined && next.startTick === undefined) {
      next.startTick = start;
      delete next.startSec;
    }
    return next;
  });
}

function hoistTopLevelAudioMix(cleaned: PlainRecord): void {
  if (cleaned.audioMix !== undefined) return;
  if (cleaned.duckingEnabled === undefined && cleaned.duckingGainDb === undefined) return;
  cleaned.audioMix = {
    duckingEnabled: cleaned.duckingEnabled ?? true,
    ...(cleaned.duckingGainDb !== undefined && { duckingGainDb: cleaned.duckingGainDb }),
  };
  delete cleaned.duckingEnabled;
  delete cleaned.duckingGainDb;
}

/** 归一化 audio_package 底乐简写、顶层参数漂移、秒换算与 ≤ 0.2s 分段微重叠。 */
export function cleanAudioPackageInput(record: PlainRecord): unknown {
  if (record.kind !== 'audio_package') return record;
  const cleaned: PlainRecord = { ...record };
  if (cleaned.audioTrackId === '' || cleaned.audioTrackId === 'audio') delete cleaned.audioTrackId;
  if (cleaned.voiceTrackId === '' || cleaned.voiceTrackId === 'voice') delete cleaned.voiceTrackId;
  hoistTopLevelAudioMix(cleaned);
  normalizeTopLevelBgm(cleaned);
  normalizeBgmSegments(cleaned);
  normalizeSfxItems(cleaned);
  return alignMusicOverlap(cleaned)?.args ?? cleaned;
}
