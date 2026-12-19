import {
  ClipSchema,
  VlogMontagePreviewSchema,
  type AssetRecord,
  type EffectSpec,
  type MediaPayload,
  type TickRange,
  type Track,
  type VlogMontageOptions,
  type VlogMontagePreview,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { resolveClipRanges } from '../timeline/timeline-resolver.js';
import {
  buildBeatGrid,
  fileBasename,
  rangeDuration,
  type VlogMontageAnalysisInput,
  type VlogMontageInput,
} from './vlog-montage-beats.js';
import { planVlogSfx } from './vlog-montage-overlays.js';
import { chooseVlogTracks, planVlogShots } from './vlog-montage-shots.js';

export {
  type PlannedVlogOverlay,
  type PlannedVlogSfx,
  type VlogMontageAnalysisInput,
  type VlogMontageInput,
} from './vlog-montage-beats.js';

interface AddVlogClipInput {
  trackId: string;
  title: string;
  range: TickRange;
  payload: MediaPayload;
  effects: EffectSpec[];
}

function appendMediaClip(
  commands: WorkCommand[],
  idFactory: () => string,
  input: AddVlogClipInput,
): string {
  const id = idFactory();
  const takeId = idFactory();
  commands.push({
    type: 'add_clip',
    trackId: input.trackId,
    clip: ClipSchema.parse({
      id,
      title: input.title,
      range: input.range,
      effects: input.effects,
      activeTakeId: takeId,
      takes: [{ id: takeId, label: input.title, payload: input.payload }],
    }),
  });
  return id;
}

function validateAndRegisterAudioAsset(
  source: VlogMontageInput['ambience'],
  ctx: {
    ocean: boolean;
    bgmAssetId: string | undefined;
    registered: Map<string, AssetRecord>;
    commands: WorkCommand[];
  },
): { asset: AssetRecord; existing: AssetRecord | undefined; trackTitle: string } {
  const asset = source?.asset;
  const trackTitle = ctx.ocean ? '环境音' : '背景音乐';
  if (!asset || asset.kind !== 'audio') throw new Error(trackTitle + '需要提供音频素材');
  if (!ctx.ocean && ctx.bgmAssetId && ctx.bgmAssetId !== asset.id) {
    throw new Error('外部音乐与所选素材不一致');
  }
  const existing = ctx.registered.get(asset.id);
  if (existing && (existing.kind !== 'audio' || existing.sha256 !== asset.sha256)) {
    throw new Error('音频素材与作品登记不一致');
  }
  if (!existing) {
    if (!source.registerAsset) throw new Error(trackTitle + '素材尚未登记');
    if ([...ctx.registered.values()].some((a) => a.sha256 === asset.sha256)) {
      throw new Error(trackTitle + '已按其他素材标识登记，请复用现有标识');
    }
    ctx.commands.push({ type: 'register_asset', asset });
    ctx.registered.set(asset.id, asset);
  }
  return { asset, existing, trackTitle };
}

function resolveAudioLoopPeriod(
  source: VlogMontageInput['ambience'],
  asset: AssetRecord,
  existing: AssetRecord | undefined,
  trackTitle: string,
): number | undefined {
  const period = source?.durationTicks ?? existing?.durationTicks ?? asset.durationTicks;
  const maxPeriod = existing?.durationTicks ?? asset.durationTicks ?? Infinity;
  if (
    period !== undefined &&
    (!Number.isSafeInteger(period) || period <= 0 || period > maxPeriod)
  ) {
    throw new Error(trackTitle + '循环区间超出可用时长');
  }
  return period;
}

function buildAudioGainEffect(
  ticks: number,
  ocean: boolean,
  options: VlogMontageOptions,
  idFactory: () => string,
): EffectSpec {
  return {
    kind: 'gain',
    id: idFactory(),
    range: { startTick: 0, endTick: ticks },
    gainDb: ocean ? options.ambienceGainDb : options.bgmGainDb,
    fadeInTicks: Math.min(ocean ? 72_000 : 48_000, Math.floor(ticks / 4)),
    fadeOutTicks: Math.min(ocean ? 120_000 : 108_000, Math.floor(ticks / 3)),
  };
}

function appendVlogAudioTrack(
  source: VlogMontageInput['ambience'],
  track: Track | undefined,
  ocean: boolean,
  ctx: {
    options: VlogMontageOptions;
    summary: VlogMontagePreview;
    registered: Map<string, AssetRecord>;
    commands: WorkCommand[];
    idFactory: () => string;
  },
): void {
  const { asset, existing, trackTitle } = validateAndRegisterAudioAsset(source, {
    ocean,
    bgmAssetId: ctx.options.bgmAssetId,
    registered: ctx.registered,
    commands: ctx.commands,
  });
  const period = resolveAudioLoopPeriod(source, asset, existing, trackTitle);
  const trackId = track?.id ?? ctx.idFactory();
  if (!track) {
    ctx.commands.push({
      type: 'add_track',
      track: { id: trackId, kind: 'audio', title: trackTitle },
    });
  }
  appendMediaClip(ctx.commands, ctx.idFactory, {
    trackId,
    title: fileBasename(source?.label || trackTitle),
    range: { startTick: ctx.summary.startTick, endTick: ctx.summary.endTick },
    payload: {
      kind: 'media',
      assetId: asset.id,
      stream: 'audio',
      ...(period !== undefined && { sourceRange: { startTick: 0, endTick: period } }),
      playback: { mode: 'play', speed: 1, reverse: false, loop: true },
    },
    effects: [
      buildAudioGainEffect(ctx.summary.totalDurationTicks, ocean, ctx.options, ctx.idFactory),
    ],
  });
}

function appendMainVideoClips(
  mainTrackId: string,
  summary: VlogMontagePreview,
  options: VlogMontageOptions,
  ctx: { commands: WorkCommand[]; idFactory: () => string },
): string[] {
  return summary.clips.map((c) => {
    const effects: EffectSpec[] = [];
    const range = { startTick: 0, endTick: rangeDuration(c.timelineRange) };
    if (c.colorGrade !== null) {
      effects.push({
        kind: 'color_grade',
        id: ctx.idFactory(),
        range,
        preset: c.colorGrade,
        intensity: options.colorIntensity,
      });
    }
    if (c.gentleZoom) {
      effects.push({
        kind: 'zoom',
        id: ctx.idFactory(),
        range,
        region: { x: 0.03, y: 0.03, width: 0.94, height: 0.94 },
        scale: 1.06,
        enterFraction: 0.5,
        exitFraction: 0,
        easing: 'smooth',
      });
    }
    return appendMediaClip(ctx.commands, ctx.idFactory, {
      trackId: mainTrackId,
      title: c.title,
      range: c.timelineRange,
      payload: {
        kind: 'media',
        stream: 'visual',
        assetId: c.assetId,
        sourceRange: c.sourceRange,
        ...(c.speed !== 1 && {
          playback: { mode: 'play', speed: c.speed, reverse: false, loop: false },
        }),
      },
      effects,
    });
  });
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
  ) {
    throw new Error('视频素材与所选镜头顺序不一致');
  }
  const { ranges } = resolveClipRanges(work);
  const startTick =
    options.startTick ??
    main.clips.reduce((end, c) => Math.max(end, (ranges.get(c.id) ?? c.range).endTick), 0);
  const musicEnabled = !!options.bgmAssetId || options.bgmPresetId !== null;
  const bgm = musicEnabled ? input.bgm : undefined;
  const grid = buildBeatGrid(bgm, options.pace);
  const { clips, transitions, elapsed, overlays, qualityWarnings } = planVlogShots(
    work,
    input,
    grid,
    startTick,
  );
  const endTick = startTick + elapsed;
  const { musicTrack, oceanTrack } = chooseVlogTracks({
    work,
    main,
    ranges,
    window: { startTick, endTick },
    options,
    musicEnabled,
  });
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
    bgmLabel: bgm ? fileBasename(bgm.label) : null,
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
  const ids = appendMainVideoClips(main.id, summary, options, { commands, idFactory });
  for (const { toIndex, ...transition } of transitions) {
    const fromClipId = ids[toIndex - 1];
    const toClipId = ids[toIndex];
    if (!fromClipId || !toClipId) throw new Error('缺少转场两端的镜头标识');
    commands.push({
      type: 'add_transition',
      transition: { id: idFactory(), fromClipId, toClipId, ...transition },
    });
  }
  const audioCtx = {
    options,
    summary,
    registered: new Map(work.assets.map((a) => [a.id, a])),
    commands,
    idFactory,
  };
  if (musicEnabled) appendVlogAudioTrack(input.bgm, musicTrack, false, audioCtx);
  if (options.includeOceanAmbience)
    appendVlogAudioTrack(input.ambience, oceanTrack, true, audioCtx);
  return {
    commands,
    overlays,
    summary,
    sfx: options.includeTransitionSfx !== false ? planVlogSfx(summary, overlays, transitions) : [],
  };
}
