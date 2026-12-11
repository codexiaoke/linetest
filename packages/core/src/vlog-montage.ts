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
  templateId: 'overlay_vlog_title' | 'overlay_location_stamp' | 'overlay_letterbox_caption';
  trackSlot: 'captions' | 'letterbox';
  range: TickRange;
  title: string;
  props: Record<string, unknown>;
}

const PACE_BPM = { relaxed: 90, coastal_vlog: 120, highlight_fast: 128 };
const BEATS_PER_ROLE = {
  coastal_vlog: { establish: 8, detail: 4, action: 6, climax: 8, closing: 8 },
  relaxed: { establish: 8, detail: 6, action: 6, climax: 8, closing: 8 },
  highlight_fast: { establish: 6, detail: 4, action: 4, climax: 6, closing: 6 },
};
const duration = (r: TickRange) => r.endTick - r.startTick;
const basename = (value: string) => value.split(/[\\/]/u).at(-1) || '未命名素材';

function defaultRole(i: number, count: number): VlogMontageRole {
  if (i === 0) return 'establish';
  if (i === count - 1) return 'closing';
  if (count >= 4 && i === count - 2) return 'climax';
  const cycle = ['action', 'detail', 'establish', 'detail'] as const;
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
    cumulative += n - 2;
    const quota = Math.round((cumulative * extraPairs) / totalWeight);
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

function pickBestSourceRange(
  window: TickRange,
  needed: number,
  shots: AssetUnderstanding['shots'] = [],
): TickRange {
  let best: TickRange | undefined;
  for (const shot of shots) {
    if (
      shot.startTick >= window.startTick &&
      shot.endTick <= window.endTick &&
      duration(shot) >= needed &&
      (!best || duration(shot) > duration(best))
    )
      best = shot;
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

function transition(style: VlogTransitionStyle, role: VlogMontageRole, prev: number, next: number) {
  const ending = role === 'climax' || role === 'closing';
  if (style === 'clean' && !ending) return null;
  let kind: TransitionSpec['kind'] = 'fade';
  let desired = 21_000;
  if (style === 'cinema') {
    kind = ending ? 'dip_black' : 'fade';
    desired = ending ? 30_000 : 24_000;
  } else if (style === 'smooth' && ending) {
    kind = role === 'climax' ? 'zoom_dissolve' : 'fade';
    desired = role === 'climax' ? 27_000 : 30_000;
  }
  const durationTicks = Math.min(desired, Math.floor(Math.min(prev, next) / 3));
  return durationTicks < 3_000 ? null : { kind, durationTicks };
}

function planOverlays(
  options: VlogMontageOptions,
  clips: VlogMontagePreviewClip[],
  specs: readonly { spec: VlogMontageClipInput }[],
) {
  const overlays: PlannedVlogOverlay[] = [];
  const first = clips[0]?.timelineRange,
    last = clips.at(-1)?.timelineRange;
  if (!first || !last) throw new Error('至少选择一个视频镜头');
  let captionEnd = first.startTick;
  if (options.openingTitle) {
    const short = duration(first) < 72_000;
    const startTick = first.startTick + (short ? 0 : 24_000);
    captionEnd = Math.min(first.endTick, first.startTick + 264_000);
    overlays.push({
      templateId: 'overlay_vlog_title',
      trackSlot: 'captions',
      range: { startTick, endTick: captionEnd },
      title: options.openingTitle.title,
      props: { ...options.openingTitle },
    });
  }
  for (const clip of clips) {
    const stamp = specs[clip.index]?.spec.locationStamp;
    if (!stamp) continue;
    const { startTick, endTick } = clip.timelineRange;
    const from = Math.max(startTick, captionEnd);
    if (from >= endTick) continue;
    overlays.push({
      templateId: 'overlay_location_stamp',
      trackSlot: 'captions',
      range: { startTick: from, endTick },
      title: stamp.location,
      props: { ...stamp },
    });
    captionEnd = endTick;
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

function planShots(
  work: WorkDocument,
  input: VlogMontageAnalysisInput,
  grid: ReturnType<typeof beatGrid>,
  startTick: number,
) {
  const { options } = input;
  const shots = input.clips.map((item, index) => {
    const spec = VlogMontageClipInputSchema.parse(item.spec);
    return { item, spec, role: spec.role ?? defaultRole(index, input.clips.length) };
  });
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
  const transitions: { toIndex: number; kind: TransitionSpec['kind']; durationTicks: number }[] =
    [];
  let elapsed = 0;
  for (const [index, { item, spec, role }] of shots.entries()) {
    const window = sourceWindow(work, item);
    const ticks = fitSlot(grid, elapsed, beats[index] ?? 2, duration(window), spec.speed);
    const needed = Math.min(duration(window), Math.max(1, Math.round(ticks * spec.speed)));
    const sourceRange =
      spec.sourceRange ?? pickBestSourceRange(window, needed, item.understanding?.shots);
    const prev = clips.at(-1);
    const enter =
      prev && transition(options.transitionStyle, role, duration(prev.timelineRange), ticks);
    if (enter) transitions.push({ toIndex: index, ...enter });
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
  const overlays = planOverlays(options, clips, shots);
  return { clips, transitions, elapsed, overlays };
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
  const { clips, transitions, elapsed, overlays } = planShots(work, input, grid, startTick);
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
  for (const { toIndex, kind, durationTicks } of transitions) {
    const fromClipId = ids[toIndex - 1],
      toClipId = ids[toIndex];
    if (!fromClipId || !toClipId) throw new Error('缺少转场两端的镜头标识');
    commands.push({
      type: 'add_transition',
      transition: { id: idFactory(), fromClipId, toClipId, kind, durationTicks },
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
  return { commands, overlays, summary };
}
