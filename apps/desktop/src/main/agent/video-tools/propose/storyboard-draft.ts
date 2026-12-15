import { randomUUID } from 'node:crypto';
import {
  AutoEditBranches,
  BGM_PRESET_CATALOG,
  ClipSchema,
  EditProposalSchema,
  TICKS_PER_SECOND,
  findDirectorPack,
  type ClipPayload,
  type ProposedCommand,
  type TickRange,
  type Track,
  type WorkDocument,
} from '@linetest/contracts';
import { compileCustomSceneModule } from '@linetest/scene-runtime';
import { availableAudioTrack, synthesizeBgmPreset } from '../../../domains/speech/index.js';
import { buildSceneTemplate, buildWorkTemplate } from '../../../domains/templates/index.js';
import { workPath } from '../../../infra/acp-policy.js';
import { createFileAtomic } from '../../../infra/atomic-fs.js';
import { transpileCustomSceneSource } from '../../../infra/media/custom-scene-compiler.js';
import { discardUnownedStagingFiles, nextStagingPath, type ToolContext } from '../tool-context.js';
import { proposeMediaPlacement } from './media-placement.js';

type StoryboardInput = ReturnType<typeof AutoEditBranches.storyboard_draft.input.parse>;
type DirectorPack = NonNullable<ReturnType<typeof findDirectorPack>>;
type StoryboardScene = StoryboardInput['scenes'][number];

interface DraftBuildState {
  readonly trackPlan: WorkDocument;
  readonly occupied: { clipId: string; trackId: string; range: TickRange }[];
  readonly commands: ProposedCommand[];
  readonly stagingScenePaths: string[];
  readonly writtenFullPaths: string[];
  readonly audioDrafts: Map<string, Buffer>;
  readonly disabledZooms: Set<string>;
  readonly createdMainClipIds: string[];
  readonly createdVoiceClipIds: string[];
}

function ensureStoryboardTrack(
  state: DraftBuildState,
  kind: 'main' | 'voice',
  title: string,
): Track {
  const existing = state.trackPlan.tracks.find((t) => t.kind === kind);
  if (existing) return existing;
  const created: Track = { id: randomUUID(), kind, title, clips: [] };
  state.trackPlan.tracks.push(created);
  state.commands.push({ type: 'add_track', track: { id: created.id, kind, title } });
  return created;
}

function computeSceneDurationTicks(scene: StoryboardScene, pack: DirectorPack): number {
  if (scene.durationSec !== undefined) return Math.round(scene.durationSec * TICKS_PER_SECOND);
  if (scene.narration) {
    const chars = scene.narration.replace(/\*\*|\s+/g, '').length;
    const estSec = Math.max(2.5, Math.min(14, (chars / pack.pacing.silentReadingCpm) * 60 + 0.6));
    return Math.round(estSec * TICKS_PER_SECOND);
  }
  if (scene.visual.kind === 'template') {
    return buildSceneTemplate(scene.visual.templateId).meta.durationTicks;
  }
  return Math.round(pack.pacing.beatSeconds * TICKS_PER_SECOND);
}

function buildSceneVisual(
  ctx: ToolContext,
  state: DraftBuildState,
  scene: StoryboardScene,
  mainClipId: string,
): { payload: ClipPayload; takeLabel: string } {
  const { editor, work } = ctx;
  if (scene.visual.kind === 'template') {
    const { meta, code, storedProps } = buildWorkTemplate(
      scene.visual.templateId,
      scene.visual.props,
      work.variables,
      scene.title,
    );
    const stagingPath = nextStagingPath(editor, `${meta.id}-${randomUUID().slice(0, 8)}.ts`);
    const transpiled = transpileCustomSceneSource(code, stagingPath, meta.runtime);
    compileCustomSceneModule(transpiled, meta.runtime);
    const fullPath = workPath(editor.repo.directory, stagingPath);
    createFileAtomic(fullPath, code);
    state.writtenFullPaths.push(fullPath);
    state.stagingScenePaths.push(stagingPath);
    return {
      takeLabel: meta.label,
      payload: {
        kind: 'custom_scene',
        path: stagingPath,
        runtime: meta.runtime,
        templateId: meta.id,
        props: storedProps,
      },
    };
  }
  if (scene.visual.kind === 'media') {
    const { assetId, sourceRange } = scene.visual;
    if (scene.visual.autoZoom === false) state.disabledZooms.add(mainClipId);
    if (!work.assets.some((a) => a.id === assetId && a.kind === 'video')) {
      throw new Error('请选择作品内已登记的视频素材');
    }
    return {
      takeLabel: scene.title,
      payload: { kind: 'media', stream: 'visual', assetId, sourceRange },
    };
  }
  return { takeLabel: scene.title, payload: scene.visual.scene };
}

function maybeAppendSceneTransition(
  state: DraftBuildState,
  pack: DirectorPack,
  pair: {
    prevMainClipId?: string | undefined;
    prevDurationTicks: number;
    mainClipId: string;
    durationTicks: number;
  },
) {
  if (
    !pair.prevMainClipId ||
    pack.preferredTransition.type === 'cut' ||
    pack.preferredTransition.durationTicks <= 0
  ) {
    return;
  }
  const maxSafeDur = Math.floor(Math.min(pair.prevDurationTicks, pair.durationTicks) / 3);
  const transitionDuration = Math.min(pack.preferredTransition.durationTicks, maxSafeDur);
  if (transitionDuration < 6000) return;
  state.commands.push({
    type: 'add_transition',
    transition: {
      id: randomUUID(),
      fromClipId: pair.prevMainClipId,
      toClipId: pair.mainClipId,
      kind: pack.preferredTransition.type,
      durationTicks: transitionDuration,
    },
  });
}

function appendSceneVoiceClip(
  state: DraftBuildState,
  voiceTrack: Track | undefined,
  scene: StoryboardScene,
  range: TickRange,
) {
  if (!scene.narration || !voiceTrack) return;
  const voiceClipId = randomUUID();
  const payload = {
    kind: 'narration' as const,
    text: scene.narration,
    words: [],
    ...(scene.secondaryNarration ? { secondaryText: scene.secondaryNarration } : {}),
  };
  state.commands.push({
    type: 'add_clip',
    trackId: voiceTrack.id,
    clip: ClipSchema.parse({
      id: voiceClipId,
      title: scene.title,
      activeTakeId: 'original',
      range,
      takes: [{ id: 'original', label: '初稿台词', payload }],
    }),
  });
  state.createdVoiceClipIds.push(voiceClipId);
  state.occupied.push({ clipId: voiceClipId, trackId: voiceTrack.id, range });
}

function appendPackBgm(state: DraftBuildState, pack: DirectorPack, bgmRange: TickRange) {
  const bgm = synthesizeBgmPreset(pack.audioPackage.bgmPresetId);
  const bgmLabel =
    BGM_PRESET_CATALOG.find(({ id }) => id === pack.audioPackage.bgmPresetId)?.label ?? '底乐';
  let audioTrack = availableAudioTrack({
    work: state.trackPlan,
    clips: state.occupied,
    kind: 'audio',
    range: bgmRange,
  });
  if (!audioTrack) {
    audioTrack = { id: randomUUID(), kind: 'audio', title: bgmLabel, clips: [] };
    state.trackPlan.tracks.push(audioTrack);
    state.commands.push({
      type: 'add_track',
      track: { id: audioTrack.id, kind: 'audio', title: bgmLabel },
    });
  }
  const draftAssetId = `audio-package-draft-${randomUUID()}-${bgm.sha256}`;
  state.audioDrafts.set(draftAssetId, bgm.wav);
  const bgmDuration = bgmRange.endTick - bgmRange.startTick;
  const fadeIn = Math.min(30_000, Math.floor(bgmDuration / 4));
  const fadeOut = Math.min(45_000, Math.floor(bgmDuration / 3));
  const bgmPayload = {
    kind: 'media' as const,
    assetId: draftAssetId,
    stream: 'audio' as const,
    playback: { mode: 'play' as const, speed: 1, reverse: false, loop: true },
  };
  const gainEffect = {
    id: randomUUID(),
    kind: 'gain' as const,
    range: { startTick: 0, endTick: bgmDuration },
    gainDb: pack.audioPackage.bgmGainDb,
    ...(fadeIn > 0 ? { fadeInTicks: fadeIn } : {}),
    ...(fadeOut > 0 ? { fadeOutTicks: fadeOut } : {}),
  };
  state.commands.push(
    {
      type: 'add_clip',
      trackId: audioTrack.id,
      clip: ClipSchema.parse({
        id: randomUUID(),
        title: bgmLabel,
        activeTakeId: 'original',
        range: bgmRange,
        takes: [{ id: 'original', label: bgmLabel, payload: bgmPayload }],
        effects: [gainEffect],
      }),
    },
    {
      type: 'set_audio_mix',
      audioMix: {
        duckingEnabled: pack.audioPackage.duckingEnabled,
        duckingGainDb: pack.audioPackage.duckingGainDb,
      },
    },
  );
}

function trackEndTick(occupied: DraftBuildState['occupied'], trackId: string | undefined): number {
  if (!trackId) return 0;
  return occupied
    .filter((clip) => clip.trackId === trackId)
    .reduce((end, clip) => Math.max(end, clip.range.endTick), 0);
}

function appendStoryboardScenes(
  ctx: ToolContext,
  state: DraftBuildState,
  pack: DirectorPack,
  options: {
    scenes: readonly StoryboardScene[];
    mainTrack: Track;
    voiceTrack: Track | undefined;
    baseStartTick: number;
  },
): number {
  let cursor = options.baseStartTick;
  let prevMainClipId: string | undefined;
  let prevDurationTicks = 0;
  for (const scene of options.scenes) {
    const durationTicks = computeSceneDurationTicks(scene, pack);
    const range: TickRange = { startTick: cursor, endTick: cursor + durationTicks };
    const mainClipId = randomUUID();
    const { payload, takeLabel } = buildSceneVisual(ctx, state, scene, mainClipId);
    state.commands.push({
      type: 'add_clip',
      trackId: options.mainTrack.id,
      clip: ClipSchema.parse({
        id: mainClipId,
        title: scene.title,
        activeTakeId: 'original',
        range,
        takes: [{ id: 'original', label: takeLabel, payload }],
      }),
    });
    state.createdMainClipIds.push(mainClipId);
    state.occupied.push({ clipId: mainClipId, trackId: options.mainTrack.id, range });
    appendSceneVoiceClip(state, options.voiceTrack, scene, range);
    maybeAppendSceneTransition(state, pack, {
      prevMainClipId,
      prevDurationTicks,
      mainClipId,
      durationTicks,
    });
    prevMainClipId = mainClipId;
    prevDurationTicks = durationTicks;
    cursor += durationTicks;
  }
  return cursor;
}

/** 按导演风格套件把分镜脚本展开为主画、旁白、转场与可选底乐的单张修改卡。 */
export async function proposeStoryboardDraftTool(ctx: ToolContext, p: StoryboardInput) {
  const { editor, work } = ctx;
  if (p.supersedesCardId !== undefined) editor.resolveOpenCard(p.supersedesCardId, 'supersede');
  const pack = findDirectorPack(p.packId);
  if (!pack) throw new Error('未知导演风格套件：' + p.packId);

  const resolved = editor.domain.resolve(work);
  const state: DraftBuildState = {
    trackPlan: { ...work, tracks: [...work.tracks] },
    occupied: resolved.clips.map(({ clipId, trackId, range }) => ({ clipId, trackId, range })),
    commands: [],
    stagingScenePaths: [],
    writtenFullPaths: [],
    audioDrafts: new Map(),
    disabledZooms: new Set(),
    createdMainClipIds: [],
    createdVoiceClipIds: [],
  };

  if ((p.aspectRatio ?? work.aspectRatio) !== work.aspectRatio && p.aspectRatio) {
    state.commands.push({ type: 'set_aspect_ratio', aspectRatio: p.aspectRatio });
  }
  state.commands.push({ type: 'set_visual_theme', visualTheme: pack.visualTheme });
  if (p.pronunciationDict?.length) {
    state.commands.push({ type: 'set_pronunciation_dict', rules: p.pronunciationDict });
  }

  const mainTrack = ensureStoryboardTrack(state, 'main', '主画');
  const voiceTrack = p.scenes.some((s) => Boolean(s.narration))
    ? ensureStoryboardTrack(state, 'voice', '旁白')
    : undefined;
  const baseStartTick = Math.max(
    trackEndTick(state.occupied, mainTrack.id),
    trackEndTick(state.occupied, voiceTrack?.id),
  );

  try {
    const cursor = appendStoryboardScenes(ctx, state, pack, {
      scenes: p.scenes,
      mainTrack,
      voiceTrack,
      baseStartTick,
    });
    if (p.includeBgm && cursor > baseStartTick) {
      appendPackBgm(state, pack, { startTick: baseStartTick, endTick: cursor });
    }
    const placement = await proposeMediaPlacement(
      ctx,
      EditProposalSchema.parse({
        summary: p.summary,
        commands: state.commands,
        stagingScenePaths: state.stagingScenePaths,
      }),
      {
        supersedesCardId: p.supersedesCardId,
        audioDrafts: state.audioDrafts,
        disabledZooms: state.disabledZooms,
      },
    );
    return AutoEditBranches.storyboard_draft.output.parse({
      packId: p.packId,
      ...placement,
      createdMainClipIds: state.createdMainClipIds,
      createdVoiceClipIds: state.createdVoiceClipIds,
      totalDurationTicks: cursor,
      stagingScenePaths: state.stagingScenePaths,
    });
  } catch (error) {
    discardUnownedStagingFiles(editor, state.stagingScenePaths, state.writtenFullPaths);
    throw error;
  }
}
