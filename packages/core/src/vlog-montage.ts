import {
  ClipSchema,
  TICKS_PER_SECOND,
  VlogMontageClipInputSchema,
  VlogMontagePreviewSchema,
  type AssetRecord,
  type AssetUnderstanding,
  type EffectSpec,
  type MediaPayload,
  type TickRange,
  type Track,
  type TransitionSpec,
  type VlogMontageClipInput,
  type VlogMontageOptions,
  type VlogMontagePace,
  type VlogMontagePreview,
  type VlogMontagePreviewClip,
  type VlogMontageRole,
  type VlogTransitionStyle,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { resolveClipRanges } from './timeline-resolver.js';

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

const PACE_BPM = { relaxed: 90, coastal_vlog: 120, highlight_fast: 128 };
const BEATS_PER_ROLE = {
  coastal_vlog: { establish: 6, detail: 4, action: 4, climax: 8, closing: 8 },
  relaxed: { establish: 8, detail: 6, action: 6, climax: 8, closing: 8 },
  highlight_fast: { establish: 4, detail: 2, action: 4, climax: 6, closing: 6 },
};
const duration = (r: TickRange) => r.endTick - r.startTick;
const basename = (value: string) => value.split(/[\\/]/u).at(-1) || '未命名素材';

function defaultRole(i: number, count: number): VlogMontageRole {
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

/** 实测拍点保留初相和局部速度。末拍之后按固定拍距外推，不展开与素材时长成比例的数组。 */
function beatGrid(bgm: VlogMontageInput['bgm'], pace: VlogMontagePace) {
  const measured = bgm?.beats ?? [];
  const beats =
    measured.length >= 4 &&
    measured.every((t, i) => Number.isSafeInteger(t) && t >= 0 && t > (measured[i - 1] ?? -1))
      ? measured
      : [];
  let bpm = bgm?.bpm;
  if (bpm !== undefined && (!Number.isFinite(bpm) || bpm <= 0)) throw new Error('音乐拍速无效');
  let period: number;
  if (bpm === undefined && beats.length) {
    const intervals = beats
      .slice(1)
      .map((t, i) => t - (beats[i] ?? 0))
      .sort((a, b) => a - b);
    const mid = Math.floor(intervals.length / 2);
    period = Math.round(
      ((intervals[mid] ?? 0) + (intervals[Math.floor((intervals.length - 1) / 2)] ?? 0)) / 2,
    );
    bpm = (60 * TICKS_PER_SECOND) / period;
  } else {
    period = Math.round((60 * TICKS_PER_SECOND) / (bpm ?? PACE_BPM[pace]));
  }
  if (!Number.isSafeInteger(period) || period < 1) throw new Error('拍距超出整数刻度范围');
  const last = beats.at(-1) ?? 0;
  const lastIndex = Math.max(0, beats.length - 1);
  const at = (i: number) => beats[i] ?? last + (i - lastIndex) * period;
  function indexAt(tick: number) {
    if (tick >= last) return lastIndex + Math.floor((tick - last) / period);
    let low = 0,
      high = lastIndex;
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
function allocateBeats(weights: number[], targetPairs: number | undefined) {
  if (targetPairs === undefined) return weights;
  const extraPairs = Math.max(0, targetPairs - weights.length);
  const totalWeight = weights.reduce((sum, n) => sum + n - 2, 0);
  let cumulative = 0,
    assigned = 0;
  return weights.map((n) => {
    // 全部为两拍细节镜时仍需均分目标时长。
    cumulative += totalWeight ? n - 2 : 1;
    const quota = Math.round((cumulative * extraPairs) / (totalWeight || weights.length));
    const pairs = 1 + quota - assigned;
    assigned = quota;
    return 2 * pairs;
  });
}

function sourceWindow(
  work: WorkDocument,
  { asset, spec, understanding }: VlogMontageInput['clips'][number],
) {
  const registered = work.assets.find((a) => a.id === spec.assetId);
  if (
    !registered ||
    registered.id !== asset.id ||
    registered.kind !== 'video' ||
    asset.kind !== 'video' ||
    registered.sha256 !== asset.sha256
  )
    throw new Error('只能剪辑当前作品已登记的视频素材');
  if (understanding && (understanding.kind !== 'video' || understanding.sha256 !== asset.sha256))
    throw new Error('镜头分析与所选视频不匹配');
  const endTick = understanding?.durationTicks ?? registered.durationTicks ?? asset.durationTicks;
  if (!endTick || !Number.isSafeInteger(endTick) || endTick <= 0)
    throw new Error('无法确定视频可用时长');
  if (spec.sourceRange && spec.sourceRange.endTick > endTick)
    throw new Error('指定源区间超出视频时长');
  return spec.sourceRange ?? { startTick: 0, endTick };
}

/** 仅供自动选段。即使单镜放不下整槽，回退窗口也不能跨过废片。 */
function longestUsableWindow(window: TickRange, shots: AssetUnderstanding['shots'] = []) {
  let best: TickRange | undefined;
  let startTick = window.startTick;
  function consider(endTick: number) {
    if (endTick - startTick > (best ? duration(best) : 0)) best = { startTick, endTick };
  }
  for (const shot of shots) {
    if (shot.startTick >= window.endTick) break;
    if (shot.endTick <= startTick || !shot.quality?.issues.includes('unusable')) continue;
    consider(shot.startTick);
    startTick = shot.endTick;
  }
  consider(window.endTick);
  return best;
}

// 时长得分介于 0.5 和 1 之间。轻微问题可由更充裕的取段余量弥补，严重问题仅在别无选择时使用。
const QUALITY_WEIGHT = { good: 1, warn: 0.85, bad: 0.35 };

function pickBestSourceRange(
  window: TickRange,
  needed: number,
  shots: AssetUnderstanding['shots'] = [],
): TickRange {
  let best: TickRange | undefined;
  let bestScore = 0;
  for (const shot of shots) {
    if (shot.quality?.issues.includes('unusable') || duration(shot) < needed) continue;
    const score =
      QUALITY_WEIGHT[shot.quality?.grade ?? 'good'] * (1 - needed / (2 * duration(shot)));
    if (score > bestScore) {
      best = shot;
      bestScore = score;
    }
  }
  const range = best ?? window;
  const spare = duration(range) - needed;
  const margin = Math.min(18_000, Math.floor(spare / 2));
  const offset =
    duration(range) > needed * 1.5 ? Math.floor(duration(range) * 0.2) : Math.floor(spare / 2);
  const startTick = range.startTick + Math.max(margin, Math.min(spare - margin, offset));
  return { startTick, endTick: startTick + needed };
}

/** 源窗口放不下整槽时先退到偶数拍、再退到一拍，极短素材保留可播放的完整长度。 */
function fitSlot(
  grid: ReturnType<typeof beatGrid>,
  elapsed: number,
  wanted: number,
  available: number,
  speed: number,
) {
  const base = grid.indexAt(elapsed);
  const span = (count: number) => grid.at(base + count) - elapsed;
  const fits = (ticks: number) => Math.round(ticks * speed) <= available;
  const full = span(wanted);
  if (fits(full)) return full;
  const fullSource = Math.max(1, Math.round(available / speed));
  if (available < TICKS_PER_SECOND / 2) return fullSource;
  let low = 0,
    high = wanted / 2;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(span(mid * 2))) low = mid;
    else high = mid - 1;
  }
  const snapped = span(low ? 2 * low : 1);
  if (snapped >= TICKS_PER_SECOND / 2 && fits(snapped)) return snapped;
  return fullSource;
}

type TransitionKind = TransitionSpec['kind'];
type ShotTransition = Pick<TransitionSpec, 'kind' | 'durationTicks' | 'direction'> & {
  toIndex: number;
};
const transitionLengths: Partial<Record<TransitionKind, number>> = {
  film_flash: 18_000,
  light_leak: 27_000,
  blur_dissolve: 27_000,
  dip_black: 30_000,
  dip_white: 30_000,
};

function entryKind(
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

function planOverlays(
  options: VlogMontageOptions,
  clips: VlogMontagePreviewClip[],
  specs: readonly { spec: VlogMontageClipInput }[],
  transitions: ShotTransition[],
) {
  const overlays: PlannedVlogOverlay[] = [];
  const first = clips[0]?.timelineRange,
    last = clips.at(-1)?.timelineRange;
  if (!first || !last) throw new Error('至少选择一个视频镜头');
  const entry = new Map(transitions.map((t) => [t.toIndex, t.durationTicks]));
  for (const { index, timelineRange } of clips) {
    const spec = specs[index]?.spec;
    if (!spec) continue;
    const { startTick, endTick } = timelineRange;
    const exit = entry.get(index + 1) ?? 0;
    const afterTransition = startTick + Math.ceil((entry.get(index) ?? 0) / 2);
    const end = endTick - Math.max(exit, 18_000);
    const start = Math.max(startTick + 12_000, afterTransition);
    const title = index === 0 && options.openingTitle;
    if (title) {
      overlays.push({
        templateId: 'overlay_vlog_title',
        trackSlot: 'captions',
        range: {
          startTick: startTick + (duration(timelineRange) < 72_000 ? 0 : 24_000),
          endTick: Math.min(endTick - exit, startTick + 264_000),
        },
        title: title.title,
        props: { ...title },
      });
    }
    // 极短镜头可用入场转场之后的全部余量，仍在出场转场前撤下；不足 0.6 秒的装饰略过。
    let range = { startTick: start, endTick: end };
    if (duration(timelineRange) < 84_000 && duration(range) < 36_000)
      range = { startTick: afterTransition, endTick: endTick - exit };
    if (duration(range) < 36_000) continue;
    if (spec.cameraRec)
      overlays.push({
        templateId: 'overlay_camera_rec',
        trackSlot: 'frame',
        range,
        title: spec.cameraRec.cameraLabel ?? '取景框',
        props: { ...spec.cameraRec },
      });
    if (title) continue;
    const captions: Pick<PlannedVlogOverlay, 'templateId' | 'title' | 'props'>[] = [];
    if (spec.chapterCard)
      captions.push({
        templateId: 'overlay_chapter_card',
        title: spec.chapterCard.title,
        props: { ...spec.chapterCard },
      });
    if (spec.locationStamp)
      captions.push({
        templateId: 'overlay_location_stamp',
        title: spec.locationStamp.location,
        props: { ...spec.locationStamp },
      });
    if (spec.polaroidNote)
      captions.push({
        templateId: 'overlay_polaroid_note',
        title: spec.polaroidNote.title,
        props: { ...spec.polaroidNote },
      });
    const count = Math.min(captions.length, Math.floor(duration(range) / 36_000));
    for (const [i, caption] of captions.slice(0, count).entries()) {
      const boundary = (n: number) => range.startTick + Math.floor((duration(range) * n) / count);
      overlays.push({
        ...caption,
        trackSlot: 'captions',
        range: { startTick: boundary(i), endTick: boundary(i + 1) },
      });
    }
  }
  if (options.letterbox)
    overlays.push({
      templateId: 'overlay_letterbox_caption',
      trackSlot: 'letterbox',
      range: { startTick: first.startTick, endTick: last.endTick },
      title: '宽银幕黑边',
      props: { ...options.letterbox },
    });
  return overlays;
}

/** 按实际切点与便签入场排音，按时间顺序保留相隔至少两秒的重音。 */
function planSfx(summary: VlogMontagePreview, overlays: PlannedVlogOverlay[]): PlannedVlogSfx[] {
  const candidates: PlannedVlogSfx[] = [];
  for (const { transitionKind, timelineRange } of summary.clips) {
    if (transitionKind === 'whip_pan' || transitionKind === 'film_flash')
      candidates.push({
        sfxId: 'whoosh',
        label: '转场气流',
        atTick: Math.max(summary.startTick, timelineRange.startTick - 10_800),
        gainDb: transitionKind === 'whip_pan' ? -4 : -5,
      });
  }
  for (const overlay of overlays)
    if (overlay.templateId === 'overlay_polaroid_note')
      candidates.push({
        sfxId: 'pop',
        label: '便签弹出',
        atTick: overlay.range.startTick,
        gainDb: -8,
      });
  const sfx: PlannedVlogSfx[] = [];
  for (const item of candidates.sort((a, b) => a.atTick - b.atTick))
    if (item.atTick - (sfx.at(-1)?.atTick ?? -Infinity) >= 120_000) sfx.push(item);
  return sfx;
}

function planShots(
  work: WorkDocument,
  input: VlogMontageAnalysisInput,
  grid: ReturnType<typeof beatGrid>,
  startTick: number,
) {
  const { options } = input;
  const qualityWarnings: NonNullable<VlogMontagePreview['qualityWarnings']> = [];
  const usable = input.clips.flatMap((item) => {
    const spec = VlogMontageClipInputSchema.parse(item.spec);
    const bounds = sourceWindow(work, item);
    const shots = item.understanding?.shots;
    if (spec.sourceRange) {
      // 导演指定的入出点优先。只提醒实际相交的部分，首尾相接不算重叠。
      for (const shot of shots ?? []) {
        if (!shot.quality?.issues.includes('unusable')) continue;
        const startTick = Math.max(bounds.startTick, shot.startTick);
        const endTick = Math.min(bounds.endTick, shot.endTick);
        if (startTick < endTick)
          qualityWarnings.push({
            assetId: spec.assetId,
            sourceRange: { startTick, endTick },
            issues: shot.quality.issues,
          });
      }
      return [{ item, spec, window: bounds, candidates: undefined }];
    }
    const window = longestUsableWindow(bounds, shots);
    const candidates = shots?.filter(
      (s) => s.startTick >= bounds.startTick && s.endTick <= bounds.endTick,
    );
    return window ? [{ item, spec, window, candidates }] : [];
  });
  if (!usable.length) throw new Error('所选视频区间全部为疑似废片，没有可用镜头');
  // 先移除没有可用区间的素材，再排首尾角色、节拍与包装，保持下标一致。
  const shots = usable.map((shot, index) => ({
    ...shot,
    role: shot.spec.role ?? defaultRole(index, usable.length),
  }));
  const target = options.targetDurationTicks;
  let targetPairs: number | undefined;
  if (target !== undefined) {
    const pairs = Math.floor(grid.indexAt(target) / 2);
    targetPairs =
      target - grid.at(pairs * 2) <= grid.at(pairs * 2 + 2) - target ? pairs : pairs + 1;
  }
  const beats = allocateBeats(
    shots.map(({ role }) => BEATS_PER_ROLE[options.pace][role]),
    targetPairs,
  );
  const clips: VlogMontagePreviewClip[] = [];
  const transitions: ShotTransition[] = [];
  let nextPanLeft = true;
  let elapsed = 0;
  for (const [index, { item, spec, role, window, candidates }] of shots.entries()) {
    const ticks = fitSlot(grid, elapsed, beats[index] ?? 2, duration(window), spec.speed);
    const needed = Math.min(duration(window), Math.max(1, Math.round(ticks * spec.speed)));
    const sourceRange = spec.sourceRange ?? pickBestSourceRange(window, needed, candidates);
    const prev = clips.at(-1);
    let enter: ShotTransition | undefined;
    if (prev) {
      const kind =
        spec.transitionKind ?? entryKind(options.transitionStyle, role, prev.role, index);
      let desired = transitionLengths[kind] ?? 21_000;
      if (!spec.transitionKind && role === 'climax' && options.transitionStyle !== 'clean')
        desired = options.transitionStyle === 'cinema' ? 33_000 : 30_000;
      const durationTicks = Math.min(
        desired,
        Math.floor(Math.min(duration(prev.timelineRange), ticks) / 3),
      );
      if (kind !== 'cut' && durationTicks >= (spec.transitionKind ? 1 : 3_000)) {
        enter = { toIndex: index, kind, durationTicks };
        if (kind === 'whip_pan') {
          enter.direction = nextPanLeft ? 'left' : 'right';
          nextPanLeft = !nextPanLeft;
        }
        transitions.push(enter);
      }
    }
    const timelineRange = { startTick: startTick + elapsed, endTick: startTick + elapsed + ticks };
    clips.push({
      index,
      assetId: spec.assetId,
      title: spec.title ?? basename(item.asset.location.path),
      role,
      sourceRange,
      timelineRange,
      speed: spec.speed,
      colorGrade: spec.colorGrade === undefined ? options.colorGrade : spec.colorGrade,
      gentleZoom: spec.gentleZoom ?? (options.gentleMotion && spec.speed >= 0.9 && index % 2 === 0),
      transitionKind: enter?.kind ?? null,
      ...(spec.locationStamp && { locationLabel: spec.locationStamp.location }),
    });
    elapsed += ticks;
  }
  const overlays = planOverlays(options, clips, shots, transitions);
  return { clips, transitions, elapsed, overlays, qualityWarnings };
}

/** 占轨使用锚点展开后的绝对区间。指定轨道优先预留，自动分轨仅从剩余空位选择。 */
function chooseTracks(
  work: WorkDocument,
  main: Track,
  ranges: ReadonlyMap<string, TickRange>,
  { startTick, endTick }: TickRange,
  options: VlogMontageOptions,
  musicEnabled: boolean,
) {
  const overlaps = (track: Track) =>
    track.clips.filter((c) => {
      const r = ranges.get(c.id) ?? c.range;
      return r.startTick < endTick && r.endTick > startTick;
    });
  const requireFree = (track: Track) => {
    const occupied = overlaps(track);
    if (occupied.some((c) => c.locks.locked || c.locks.elementIds.length))
      throw new Error(track.title + '目标区间有定稿片段');
    if (occupied.length) throw new Error(track.title + '目标区间已有片段');
    return track;
  };
  requireFree(main);
  const audioTracks = work.tracks.filter((t) => t.kind === 'audio');
  function explicitAudio(id?: string) {
    if (id === undefined) return;
    const track = audioTracks.find((t) => t.id === id);
    if (!track) throw new Error('找不到指定的音频轨道');
    return requireFree(track);
  }
  const requestedMusic = explicitAudio(options.audioTrackId),
    requestedOcean = explicitAudio(options.ambienceTrackId);
  if (
    musicEnabled &&
    options.includeOceanAmbience &&
    requestedMusic &&
    requestedMusic === requestedOcean
  )
    throw new Error('背景音乐和海浪需要不同的音频轨道');
  const free = audioTracks.filter((t) => !overlaps(t).length);
  const musicTrack = musicEnabled
    ? (requestedMusic ?? free.find((t) => !options.includeOceanAmbience || t !== requestedOcean))
    : undefined;
  const oceanTrack = requestedOcean ?? free.find((t) => t !== musicTrack);
  return { musicTrack, oceanTrack };
}

function prepare(work: WorkDocument, input: VlogMontageAnalysisInput) {
  const { options } = input;
  const main = work.tracks.find(
    (t) => t.kind === 'main' && (!options.mainTrackId || t.id === options.mainTrackId),
  );
  if (!main) throw new Error('找不到目标主画面轨');
  if (
    input.clips.length !== options.clips.length ||
    !input.clips.length ||
    input.clips.length > 40 ||
    input.clips.some(({ spec }, i) => spec.assetId !== options.clips[i]?.assetId)
  )
    throw new Error('视频素材与所选镜头顺序不一致');
  const { ranges } = resolveClipRanges(work);
  const startTick =
    options.startTick ??
    main.clips.reduce((end, c) => Math.max(end, (ranges.get(c.id) ?? c.range).endTick), 0);
  const musicEnabled = !!options.bgmAssetId || options.bgmPresetId !== null;
  const bgm = musicEnabled ? input.bgm : undefined;
  const grid = beatGrid(bgm, options.pace);
  const { clips, transitions, elapsed, overlays, qualityWarnings } = planShots(
    work,
    input,
    grid,
    startTick,
  );
  const endTick = startTick + elapsed;
  const { musicTrack, oceanTrack } = chooseTracks(
    work,
    main,
    ranges,
    { startTick, endTick },
    options,
    musicEnabled,
  );
  const summary: VlogMontagePreview = VlogMontagePreviewSchema.parse({
    clipCount: clips.length,
    totalDurationTicks: elapsed,
    startTick,
    endTick,
    bpm: grid.bpm,
    beatSynced: grid.bpm !== null,
    colorGrade: options.colorGrade,
    transitionCount: transitions.length,
    overlayCount: overlays.length,
    bgmLabel: bgm ? basename(bgm.label) : null,
    ambienceEnabled: options.includeOceanAmbience,
    ...(qualityWarnings.length && { qualityWarnings }),
    clips,
  });
  return { main, summary, overlays, transitions, musicEnabled, musicTrack, oceanTrack };
}

/** 工作台预览与正式规划共用拍点、源窗口和占轨校验；不分配任何作品 ID。 */
export function analyzeVlogMontage(
  work: WorkDocument,
  input: VlogMontageAnalysisInput,
): VlogMontagePreview {
  return prepare(work, input).summary;
}

/** 从同一份预览生成稳定的命令序列。宿主须提供启用的音频素材与全局唯一的新 ID 序列。 */
export function planVlogMontage(work: WorkDocument, input: VlogMontageInput) {
  const { main, summary, overlays, transitions, musicEnabled, musicTrack, oceanTrack } = prepare(
    work,
    input,
  );
  const { options, idFactory } = input;
  const commands: WorkCommand[] = [];
  function addClip(
    trackId: string,
    title: string,
    range: TickRange,
    payload: MediaPayload,
    effects: EffectSpec[],
  ) {
    const id = idFactory(),
      takeId = idFactory();
    commands.push({
      type: 'add_clip',
      trackId,
      clip: ClipSchema.parse({
        id,
        title,
        range,
        effects,
        activeTakeId: takeId,
        takes: [{ id: takeId, label: title, payload }],
      }),
    });
    return id;
  }
  const ids = summary.clips.map((c) => {
    const effects: EffectSpec[] = [];
    const range = { startTick: 0, endTick: duration(c.timelineRange) };
    if (c.colorGrade !== null)
      effects.push({
        kind: 'color_grade',
        id: idFactory(),
        range,
        preset: c.colorGrade,
        intensity: options.colorIntensity,
      });
    if (c.gentleZoom)
      effects.push({
        kind: 'zoom',
        id: idFactory(),
        range,
        region: { x: 0.03, y: 0.03, width: 0.94, height: 0.94 },
        scale: 1.06,
        enterFraction: 0.5,
        exitFraction: 0,
        easing: 'smooth',
      });
    return addClip(
      main.id,
      c.title,
      c.timelineRange,
      {
        kind: 'media',
        stream: 'visual',
        assetId: c.assetId,
        sourceRange: c.sourceRange,
        ...(c.speed !== 1 && {
          playback: { mode: 'play', speed: c.speed, reverse: false, loop: false },
        }),
      },
      effects,
    );
  });
  for (const { toIndex, ...transition } of transitions) {
    const fromClipId = ids[toIndex - 1],
      toClipId = ids[toIndex];
    if (!fromClipId || !toClipId) throw new Error('缺少转场两端的镜头标识');
    commands.push({
      type: 'add_transition',
      transition: { id: idFactory(), fromClipId, toClipId, ...transition },
    });
  }
  const registered = new Map(work.assets.map((a) => [a.id, a]));
  function addAudio(
    source: VlogMontageInput['ambience'],
    track: Track | undefined,
    ocean: boolean,
  ) {
    const asset = source?.asset;
    const trackTitle = ocean ? '环境音' : '背景音乐';
    if (!asset || asset.kind !== 'audio') throw new Error(trackTitle + '需要提供音频素材');
    if (!ocean && options.bgmAssetId && options.bgmAssetId !== asset.id)
      throw new Error('外部音乐与所选素材不一致');
    const existing = registered.get(asset.id);
    if (existing && (existing.kind !== 'audio' || existing.sha256 !== asset.sha256))
      throw new Error('音频素材与作品登记不一致');
    if (!existing) {
      if (!source.registerAsset) throw new Error(trackTitle + '素材尚未登记');
      if ([...registered.values()].some((a) => a.sha256 === asset.sha256))
        throw new Error(trackTitle + '已按其他素材标识登记，请复用现有标识');
      commands.push({ type: 'register_asset', asset });
      registered.set(asset.id, asset);
    }
    const period = source.durationTicks ?? existing?.durationTicks ?? asset.durationTicks;
    if (
      period !== undefined &&
      (!Number.isSafeInteger(period) ||
        period <= 0 ||
        period > (existing?.durationTicks ?? asset.durationTicks ?? Infinity))
    )
      throw new Error(trackTitle + '循环区间超出可用时长');
    const trackId = track?.id ?? idFactory();
    if (!track)
      commands.push({
        type: 'add_track',
        track: { id: trackId, kind: 'audio', title: trackTitle },
      });
    const ticks = summary.totalDurationTicks;
    addClip(
      trackId,
      basename(source.label || trackTitle),
      { startTick: summary.startTick, endTick: summary.endTick },
      {
        kind: 'media',
        assetId: asset.id,
        stream: 'audio',
        ...(period !== undefined && { sourceRange: { startTick: 0, endTick: period } }),
        playback: { mode: 'play', speed: 1, reverse: false, loop: true },
      },
      [
        {
          kind: 'gain',
          id: idFactory(),
          range: { startTick: 0, endTick: ticks },
          gainDb: ocean ? options.ambienceGainDb : options.bgmGainDb,
          fadeInTicks: Math.min(ocean ? 72_000 : 48_000, Math.floor(ticks / 4)),
          fadeOutTicks: Math.min(ocean ? 120_000 : 108_000, Math.floor(ticks / 3)),
        },
      ],
    );
  }
  if (musicEnabled) addAudio(input.bgm, musicTrack, false);
  if (options.includeOceanAmbience) addAudio(input.ambience, oceanTrack, true);
  return {
    commands,
    overlays,
    summary,
    sfx: options.includeTransitionSfx !== false ? planSfx(summary, overlays) : [],
  };
}
