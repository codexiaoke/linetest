import {
  originalAudioId,
  participatesInMix,
  TICKS_PER_SECOND,
  type TickRange,
} from '@linetest/contracts';
import { activeTake, type ClipView, type WorkView } from '../../../shared/model';

type Work = Pick<WorkView['work'], 'tracks' | 'assets'>;
export type LineUsage = 'full' | 'partial' | 'unused';
const TOLERANCE_TICKS = (150 * TICKS_PER_SECOND) / 1000;

function pairKey(clip: ClipView, source: TickRange) {
  return [clip.range.startTick, clip.range.endTick, source.startTick, source.endTick].join(':');
}

/** 旧版同步旁白没有原视频 ID。只匹配宿主抽取的音轨和唯一同位、同取段的静音画面，
 * 作品位置仅用于识别配对，不参与原片覆盖计算。 */
function legacyVoiceSource(work: Work) {
  const extracted = new Set(
    work.assets
      .filter(
        (a) =>
          a.kind === 'audio' &&
          a.location.kind === 'archived' &&
          a.location.path.startsWith('assets/voice-extract-'),
      )
      .map((a) => a.id),
  );
  const pairs = new Map<string, string | undefined>();
  for (const track of work.tracks) {
    for (const clip of track.clips) {
      const p = activeTake(clip)?.payload;
      if (
        p?.kind !== 'media' ||
        p.stream !== 'visual' ||
        !p.sourceRange ||
        p.sourceAudio?.mode === 'on'
      )
        continue;
      const key = pairKey(clip, p.sourceRange);
      pairs.set(key, pairs.has(key) && pairs.get(key) !== p.assetId ? undefined : p.assetId);
    }
  }
  return (clip: ClipView, id: string, source?: TickRange) =>
    source && extracted.has(id) ? pairs.get(pairKey(clip, source)) : undefined;
}

function matchingPayload(
  clip: ClipView,
  assetId: string,
  legacySource: ReturnType<typeof legacyVoiceSource>,
) {
  const payload = activeTake(clip)?.payload;
  if (payload?.kind !== 'media' && payload?.kind !== 'narration') return;
  if (payload.assetId === assetId) return payload;
  if (payload.kind !== 'narration' || !payload.assetId) return;
  const videoId = payload.sourceVideoId ?? legacySource(clip, payload.assetId, payload.sourceRange);
  if (videoId === assetId) return payload;
}

/** 仅采用当前候选。成片静音和独奏与混音一致，工作台临时试听开关不改变用量。 */
function collectRanges(work: Work, assetId: string) {
  const hasSolo = work.tracks.some((track) => track.solo && participatesInMix(track));
  const legacySource = legacyVoiceSource(work);
  const ranges: TickRange[] = [];
  let placed = false;
  for (const track of work.tracks) {
    const audible = !track.muted && (!hasSolo || track.solo);
    for (const clip of track.clips) {
      const payload = matchingPayload(clip, assetId, legacySource);
      if (!payload) continue;
      placed = true;
      if (!audible) continue;
      if (payload.kind === 'media' && payload.stream === 'visual' && !originalAudioId(payload))
        continue;
      // 旧片段缺省从原片零点播放，只借用片段时长，不能把作品入点当作素材入点。
      ranges.push(
        payload.sourceRange ?? { startTick: 0, endTick: clip.range.endTick - clip.range.startTick },
      );
    }
  }
  return { placed, ranges };
}

/** 先按原片时间合并重复、重叠与相接的半开区间。合并只改副本，不改只读快照。 */
function unionRanges(ranges: TickRange[]) {
  const merged: TickRange[] = [];
  for (const range of ranges.sort((a, b) => a.startTick - b.startTick)) {
    const last = merged.at(-1);
    if (last && last.endTick >= range.startTick)
      last.endTick = Math.max(last.endTick, range.endTick);
    else merged.push({ ...range });
  }
  return merged;
}

function classifyCoverage(line: TickRange, coveredTicks: number): LineUsage {
  // 短句两条阈值可能重叠，零交集始终未用，实际覆盖整句则始终完整。
  if (coveredTicks === 0) return 'unused';
  if (coveredTicks >= line.endTick - line.startTick - TOLERANCE_TICKS) return 'full';
  return coveredTicks < TOLERANCE_TICKS ? 'unused' : 'partial';
}

/** 原句按素材时间有序。游标跳过已结束的取段，跨句取段保留给下一句，句内空洞不计时。 */
export function transcriptUsage(work: Work, assetId: string, lines: readonly TickRange[]) {
  const { placed, ranges } = collectRanges(work, assetId);
  const merged = unionRanges(ranges);
  let cursor = 0;
  const counts = { full: 0, partial: 0, unused: 0 };
  const states = lines.map((line) => {
    while ((merged[cursor]?.endTick ?? Infinity) <= line.startTick) cursor++;
    let coveredTicks = 0;
    for (let i = cursor; i < merged.length; i++) {
      const range = merged[i];
      if (!range || range.startTick >= line.endTick) break;
      coveredTicks +=
        Math.min(line.endTick, range.endTick) - Math.max(line.startTick, range.startTick);
    }
    const state = classifyCoverage(line, coveredTicks);
    counts[state]++;
    return state;
  });
  const status = ranges.length ? 'audible' : placed ? 'visual' : 'absent';
  return { status, states, ...counts, used: counts.full + counts.partial, total: lines.length };
}
