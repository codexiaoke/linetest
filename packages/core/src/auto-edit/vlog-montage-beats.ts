import {
  TICKS_PER_SECOND,
  type AssetRecord,
  type AssetUnderstanding,
  type TickRange,
  type TransitionSpec,
  type VlogMontageClipInput,
  type VlogMontageOptions,
  type VlogMontagePace,
  type VlogMontageRole,
  type VlogTransitionStyle,
  type WorkDocument,
} from '@linetest/contracts';

/** 预览只需素材与时间数据。底乐拍点相对音乐入点，宿主在生成命令前补齐音频记录。 */
export interface VlogMontageAnalysisInput {
  clips: readonly {
    spec: VlogMontageClipInput;
    asset: AssetRecord;
    understanding?: AssetUnderstanding;
  }[];
  bgm?: {
    asset?: AssetRecord;
    label: string;
    bpm?: number;
    beats?: readonly number[];
    durationTicks: number;
    registerAsset?: boolean;
  };
  ambience?: {
    asset?: AssetRecord;
    label?: string;
    durationTicks?: number;
    registerAsset?: boolean;
  };
  options: VlogMontageOptions;
  idFactory?: () => string;
}

/** 正式规划由宿主提供不会与作品现有实体冲突的 ID 分配器。 */
export interface VlogMontageInput extends VlogMontageAnalysisInput {
  idFactory: () => string;
}

/** 宿主按槽位物化透明模板；同槽的绝对半开区间互不重叠。 */
export interface PlannedVlogOverlay {
  templateId:
    | 'overlay_vlog_title'
    | 'overlay_location_stamp'
    | 'overlay_letterbox_caption'
    | 'overlay_camera_rec'
    | 'overlay_polaroid_note'
    | 'overlay_chapter_card';
  trackSlot: 'captions' | 'frame' | 'letterbox';
  range: TickRange;
  title: string;
  props: Record<string, unknown>;
}

/** 微音效使用作品绝对刻度，增益以 dB 表示；宿主负责裁短末尾并归档。 */
export interface PlannedVlogSfx {
  sfxId: 'whoosh' | 'pop' | 'ding';
  atTick: number;
  gainDb: number;
  label: string;
}

export type TransitionKind = TransitionSpec['kind'];
export type ShotTransition = Pick<TransitionSpec, 'kind' | 'durationTicks' | 'direction'> & {
  toIndex: number;
};

export interface BeatGrid {
  at: (index: number) => number;
  indexAt: (tick: number) => number;
  bpm: number | null;
}

export const PACE_BPM = { relaxed: 90, coastal_vlog: 120, highlight_fast: 128 };
export const BEATS_PER_ROLE = {
  coastal_vlog: { establish: 6, detail: 4, action: 4, climax: 8, closing: 8 },
  relaxed: { establish: 8, detail: 6, action: 6, climax: 8, closing: 8 },
  highlight_fast: { establish: 4, detail: 2, action: 4, climax: 6, closing: 6 },
};
export const TRANSITION_LENGTHS: Partial<Record<TransitionKind, number>> = {
  film_flash: 18_000,
  light_leak: 27_000,
  blur_dissolve: 27_000,
  dip_black: 30_000,
  dip_white: 30_000,
};

// 时长得分介于 0.5 和 1 之间。轻微问题可由更充裕的取段余量弥补，严重问题仅在别无选择时使用。
const QUALITY_WEIGHT = { good: 1, warn: 0.85, bad: 0.35 };

export const rangeDuration = (r: TickRange) => r.endTick - r.startTick;
export const fileBasename = (value: string) => value.split(/[\\/]/u).at(-1) || '未命名素材';

export function defaultRole(i: number, count: number): VlogMontageRole {
  if (i === 0) return 'establish';
  if (i === count - 1) return 'closing';
  if (count >= 4 && i === count - 2) return 'climax';
  // 第二组把动作放到偶数索引镜头，让缺省角色也能交替出现甩镜和硬切。
  const cycle = [
    'action',
    'detail',
    'establish',
    'detail',
    'detail',
    'action',
    'establish',
    'detail',
  ] as const;
  return cycle[(i - 1) % cycle.length] ?? 'detail';
}

function validMeasuredBeats(measured: readonly number[] | undefined): readonly number[] {
  if (!measured || measured.length < 4) return [];
  const valid = measured.every(
    (t, i) => Number.isSafeInteger(t) && t >= 0 && t > (measured[i - 1] ?? -1),
  );
  return valid ? measured : [];
}

function resolveBeatPeriod(
  bgmBpm: number | undefined,
  beats: readonly number[],
  pace: VlogMontagePace,
): { bpm: number | undefined; period: number } {
  if (bgmBpm !== undefined && (!Number.isFinite(bgmBpm) || bgmBpm <= 0)) {
    throw new Error('音乐拍速无效');
  }
  if (bgmBpm === undefined && beats.length) {
    const intervals = beats
      .slice(1)
      .map((t, i) => t - (beats[i] ?? 0))
      .sort((a, b) => a - b);
    const mid = Math.floor(intervals.length / 2);
    const period = Math.round(
      ((intervals[mid] ?? 0) + (intervals[Math.floor((intervals.length - 1) / 2)] ?? 0)) / 2,
    );
    return { bpm: (60 * TICKS_PER_SECOND) / period, period };
  }
  return {
    bpm: bgmBpm,
    period: Math.round((60 * TICKS_PER_SECOND) / (bgmBpm ?? PACE_BPM[pace])),
  };
}

/** 实测拍点保留初相和局部速度。末拍之后按固定拍距外推，不展开与素材时长成比例的数组。 */
export function buildBeatGrid(bgm: VlogMontageInput['bgm'], pace: VlogMontagePace): BeatGrid {
  const beats = validMeasuredBeats(bgm?.beats);
  const { bpm, period } = resolveBeatPeriod(bgm?.bpm, beats, pace);
  if (!Number.isSafeInteger(period) || period < 1) throw new Error('拍距超出整数刻度范围');
  const last = beats.at(-1) ?? 0;
  const lastIndex = Math.max(0, beats.length - 1);
  const at = (i: number) => beats[i] ?? last + (i - lastIndex) * period;
  function indexAt(tick: number) {
    if (tick >= last) return lastIndex + Math.floor((tick - last) / period);
    let low = 0;
    let high = lastIndex;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (at(mid) <= tick) low = mid;
      else high = mid - 1;
    }
    return low;
  }
  return { at, indexAt, bpm: bpm ?? null };
}

/** 给每镜保留两拍底线，按累计权重取整，避免每镜独立取整使总时长逐步偏移。 */
export function allocateBeats(weights: number[], targetPairs: number | undefined): number[] {
  if (targetPairs === undefined) return weights;
  const extraPairs = Math.max(0, targetPairs - weights.length);
  const totalWeight = weights.reduce((sum, n) => sum + n - 2, 0);
  let cumulative = 0;
  let assigned = 0;
  return weights.map((n) => {
    // 全部为两拍细节镜时仍需均分目标时长。
    cumulative += totalWeight ? n - 2 : 1;
    const quota = Math.round((cumulative * extraPairs) / (totalWeight || weights.length));
    const pairs = 1 + quota - assigned;
    assigned = quota;
    return 2 * pairs;
  });
}

function assertRegisteredVideo(
  work: WorkDocument,
  asset: AssetRecord,
  spec: VlogMontageClipInput,
  understanding?: AssetUnderstanding,
): AssetRecord {
  const registered = work.assets.find((a) => a.id === spec.assetId);
  const matches =
    registered !== undefined &&
    registered.id === asset.id &&
    registered.kind === 'video' &&
    asset.kind === 'video' &&
    registered.sha256 === asset.sha256;
  if (!matches) throw new Error('只能剪辑当前作品已登记的视频素材');
  if (understanding && (understanding.kind !== 'video' || understanding.sha256 !== asset.sha256)) {
    throw new Error('镜头分析与所选视频不匹配');
  }
  return registered;
}

export function resolveSourceWindow(
  work: WorkDocument,
  item: VlogMontageInput['clips'][number],
): TickRange {
  const registered = assertRegisteredVideo(work, item.asset, item.spec, item.understanding);
  const endTick =
    item.understanding?.durationTicks ?? registered.durationTicks ?? item.asset.durationTicks;
  if (!endTick || !Number.isSafeInteger(endTick) || endTick <= 0) {
    throw new Error('无法确定视频可用时长');
  }
  if (item.spec.sourceRange && item.spec.sourceRange.endTick > endTick) {
    throw new Error('指定源区间超出视频时长');
  }
  return item.spec.sourceRange ?? { startTick: 0, endTick };
}

/** 仅供自动选段。即使单镜放不下整槽，回退窗口也不能跨过废片。 */
export function longestUsableWindow(
  window: TickRange,
  shots: AssetUnderstanding['shots'] = [],
): TickRange | undefined {
  let best: TickRange | undefined;
  let startTick = window.startTick;
  const consider = (endTick: number) => {
    if (endTick - startTick > (best ? rangeDuration(best) : 0)) best = { startTick, endTick };
  };
  for (const shot of shots) {
    if (shot.startTick >= window.endTick) break;
    if (shot.endTick <= startTick || !shot.quality?.issues.includes('unusable')) continue;
    consider(shot.startTick);
    startTick = shot.endTick;
  }
  consider(window.endTick);
  return best;
}

export function pickBestSourceRange(
  window: TickRange,
  needed: number,
  shots: AssetUnderstanding['shots'] = [],
): TickRange {
  let best: TickRange | undefined;
  let bestScore = 0;
  for (const shot of shots) {
    if (shot.quality?.issues.includes('unusable') || rangeDuration(shot) < needed) continue;
    const score =
      QUALITY_WEIGHT[shot.quality?.grade ?? 'good'] * (1 - needed / (2 * rangeDuration(shot)));
    if (score > bestScore) {
      best = shot;
      bestScore = score;
    }
  }
  const range = best ?? window;
  const spare = rangeDuration(range) - needed;
  const margin = Math.min(18_000, Math.floor(spare / 2));
  const offset =
    rangeDuration(range) > needed * 1.5
      ? Math.floor(rangeDuration(range) * 0.2)
      : Math.floor(spare / 2);
  const startTick = range.startTick + Math.max(margin, Math.min(spare - margin, offset));
  return { startTick, endTick: startTick + needed };
}

/** 源窗口放不下整槽时先退到偶数拍、再退到一拍，极短素材保留可播放的完整长度。 */
export function fitBeatSlot(
  grid: BeatGrid,
  slot: { elapsed: number; wanted: number; available: number; speed: number },
): number {
  const { elapsed, wanted, available, speed } = slot;
  const base = grid.indexAt(elapsed);
  const span = (count: number) => grid.at(base + count) - elapsed;
  const fits = (ticks: number) => Math.round(ticks * speed) <= available;
  const full = span(wanted);
  if (fits(full)) return full;
  const fullSource = Math.max(1, Math.round(available / speed));
  if (available < TICKS_PER_SECOND / 2) return fullSource;
  let low = 0;
  let high = wanted / 2;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(span(mid * 2))) low = mid;
    else high = mid - 1;
  }
  const snapped = span(low ? 2 * low : 1);
  if (snapped >= TICKS_PER_SECOND / 2 && fits(snapped)) return snapped;
  return fullSource;
}

export function entryTransitionKind(
  style: VlogTransitionStyle,
  role: VlogMontageRole,
  previous: VlogMontageRole,
  index: number,
): TransitionKind {
  if (role === 'climax') return 'light_leak';
  if (role === 'closing') return style === 'cinema' ? 'dip_black' : 'film_flash';
  if (style === 'clean') return 'cut';
  if (style === 'cinema') return role === 'establish' ? 'light_leak' : 'blur_dissolve';
  if (role === 'detail') return previous === 'detail' ? 'cut' : 'blur_dissolve';
  return role === 'establish' || index % 2 === 1 ? 'whip_pan' : 'cut';
}
