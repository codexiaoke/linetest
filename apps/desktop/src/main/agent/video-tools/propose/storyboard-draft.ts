import { randomUUID } from 'node:crypto';
import {
  AutoEditBranches,
  ClipSchema,
  EditProposalSchema,
  type ClipPayload,
  type StyleKit,
  type TickRange,
  type Track,
} from '@linetest/contracts';
import { discardUnownedStagingFiles, type ToolContext } from '../tool-context.js';
import {
  appendStyleBgm,
  computeSceneDurationTicks,
  ensureStoryboardTrack,
  materializeDraftTemplate,
  maybeAppendSceneTransition,
  resolveDraftStyle,
  trackEndTick,
  type DraftBuildState,
  type ResolvedDraftStyle,
  type StoryboardInput,
  type StoryboardScene,
} from '../storyboard/helpers.js';
import { appendSceneOverlays } from '../storyboard/overlays.js';
import { proposeMediaPlacement } from './media-placement.js';

function buildSceneVisual(
  ctx: ToolContext,
  state: DraftBuildState,
  scene: StoryboardScene,
  mainClipId: string,
): { payload: ClipPayload; takeLabel: string; templateDurationTicks?: number; isMedia: boolean } {
  if (scene.visual.kind === 'template') {
    const built = materializeDraftTemplate(ctx, state, {
      templateId: scene.visual.templateId,
      props: scene.visual.props,
      title: scene.title,
    });
    return {
      takeLabel: built.takeLabel,
      payload: built.payload,
      templateDurationTicks: built.durationTicks,
      isMedia: false,
    };
  }
  if (scene.visual.kind === 'media') {
    const { assetId, sourceRange } = scene.visual;
    if (scene.visual.autoZoom === false) state.disabledZooms.add(mainClipId);
    const hasAsset = ctx.work.assets.some(
      (a) => a.id === assetId && (a.kind === 'video' || a.kind === 'image'),
    );
    if (!hasAsset) throw new Error('请选择作品内已登记的视频或图片素材');
    return {
      takeLabel: scene.title,
      payload: { kind: 'media', stream: 'visual', assetId, sourceRange },
      isMedia: true,
    };
  }
  return { takeLabel: scene.title, payload: scene.visual.scene, isMedia: false };
}

function appendSceneVoiceClip(
  state: DraftBuildState,
  voiceTrack: Track | undefined,
  scene: StoryboardScene,
  range: TickRange,
): void {
  if (!scene.narration || !voiceTrack) return;
  const voiceClipId = randomUUID();
  state.commands.push({
    type: 'add_clip',
    trackId: voiceTrack.id,
    clip: ClipSchema.parse({
      id: voiceClipId,
      title: scene.title,
      activeTakeId: 'original',
      range,
      takes: [
        {
          id: 'original',
          label: '初稿台词',
          payload: {
            kind: 'narration',
            text: scene.narration,
            words: [],
            ...(scene.secondaryNarration ? { secondaryText: scene.secondaryNarration } : {}),
          },
        },
      ],
    }),
  });
  state.createdVoiceClipIds.push(voiceClipId);
  state.occupied.push({ clipId: voiceClipId, trackId: voiceTrack.id, range });
}

function appendStoryboardScenes(
  ctx: ToolContext,
  state: DraftBuildState,
  styleKit: StyleKit,
  options: {
    readonly scenes: readonly StoryboardScene[];
    readonly mainTrack: Track;
    readonly voiceTrack: Track | undefined;
    readonly baseStartTick: number;
  },
): number {
  let cursor = options.baseStartTick;
  let prevMainClipId: string | undefined;
  let prevDurationTicks = 0;
  for (let i = 0; i < options.scenes.length; i += 1) {
    const scene = options.scenes[i];
    if (!scene) continue;
    const mainClipId = randomUUID();
    const { payload, takeLabel, templateDurationTicks, isMedia } = buildSceneVisual(
      ctx,
      state,
      scene,
      mainClipId,
    );
    const durationTicks = computeSceneDurationTicks(scene, styleKit, templateDurationTicks);
    const range: TickRange = { startTick: cursor, endTick: cursor + durationTicks };
    const mainClip = ClipSchema.parse({
      id: mainClipId,
      title: scene.title,
      activeTakeId: 'original',
      range,
      takes: [{ id: 'original', label: takeLabel, payload }],
    });
    state.commands.push({ type: 'add_clip', trackId: options.mainTrack.id, clip: mainClip });
    state.createdMainClipIds.push(mainClipId);
    state.occupied.push({ clipId: mainClipId, trackId: options.mainTrack.id, range });
    appendSceneOverlays(ctx, state, scene, {
      sceneRange: range,
      mainClip,
      mainIsVisualMedia: isMedia,
    });
    appendSceneVoiceClip(state, options.voiceTrack, scene, range);
    maybeAppendSceneTransition(state, styleKit, {
      prevMainClipId,
      prevDurationTicks,
      mainClipId,
      durationTicks,
      index: Math.max(0, i - 1),
    });
    prevMainClipId = mainClipId;
    prevDurationTicks = durationTicks;
    cursor += durationTicks;
  }
  return cursor;
}

function appendInitialSetupCommands(
  ctx: ToolContext,
  state: DraftBuildState,
  p: StoryboardInput,
  resolved: ResolvedDraftStyle,
): void {
  if (p.aspectRatio && p.aspectRatio !== ctx.work.aspectRatio) {
    state.commands.push({ type: 'set_aspect_ratio', aspectRatio: p.aspectRatio });
  }
  const { styleKit, blueprintId } = resolved;
  const { duckingEnabled, duckingGainDb } = styleKit.audioPackage;
  state.commands.push({
    type: 'apply_style_kit',
    styleKitId: styleKit.id,
    styleKitName: styleKit.name,
    ...(blueprintId ? { blueprintId } : {}),
    visualTheme: styleKit.visualTheme,
    ...(p.includeBgm ? { audioMix: { duckingEnabled, duckingGainDb } } : {}),
  });
  if (p.pronunciationDict?.length) {
    state.commands.push({ type: 'set_pronunciation_dict', rules: p.pronunciationDict });
  }
}

function createDraftState(ctx: ToolContext): DraftBuildState {
  const resolved = ctx.editor.domain.resolve(ctx.work);
  return {
    trackPlan: { ...ctx.work, tracks: [...ctx.work.tracks] },
    occupied: resolved.clips.map(({ clipId, trackId, range }) => ({ clipId, trackId, range })),
    commands: [],
    stagingScenePaths: [],
    writtenFullPaths: [],
    audioDrafts: new Map(),
    disabledZooms: new Set(),
    createdMainClipIds: [],
    createdOverlayClipIds: [],
    createdVoiceClipIds: [],
  };
}

/** 按统一风格包与可选成片配方将多层分镜展开为主画、叠加层、旁白、转场与底乐的单张修改卡。 */
export async function proposeStoryboardDraftTool(ctx: ToolContext, p: StoryboardInput) {
  const { editor } = ctx;
  if (p.supersedesCardId !== undefined) editor.resolveOpenCard(p.supersedesCardId, 'supersede');
  const resolvedStyle = resolveDraftStyle(ctx, p);
  const state = createDraftState(ctx);
  appendInitialSetupCommands(ctx, state, p, resolvedStyle);

  const mainTrack = ensureStoryboardTrack(state, 'main', '主画');
  const voiceTrack = p.scenes.some((s) => Boolean(s.narration))
    ? ensureStoryboardTrack(state, 'voice', '旁白')
    : undefined;
  const baseStartTick = Math.max(
    trackEndTick(state.occupied, mainTrack.id),
    trackEndTick(state.occupied, voiceTrack?.id),
  );

  try {
    const cursor = appendStoryboardScenes(ctx, state, resolvedStyle.styleKit, {
      scenes: p.scenes,
      mainTrack,
      voiceTrack,
      baseStartTick,
    });
    if (p.includeBgm && cursor > baseStartTick) {
      appendStyleBgm(state, resolvedStyle.styleKit, { startTick: baseStartTick, endTick: cursor });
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
      styleKitId: resolvedStyle.styleKit.id,
      ...(resolvedStyle.blueprintId ? { blueprintId: resolvedStyle.blueprintId } : {}),
      ...(resolvedStyle.legacyPackId ? { packId: resolvedStyle.legacyPackId } : {}),
      ...placement,
      createdMainClipIds: state.createdMainClipIds,
      ...(state.createdOverlayClipIds.length
        ? { createdOverlayClipIds: state.createdOverlayClipIds }
        : {}),
      createdVoiceClipIds: state.createdVoiceClipIds,
      totalDurationTicks: cursor,
      stagingScenePaths: state.stagingScenePaths,
    });
  } catch (error) {
    discardUnownedStagingFiles(editor, state.stagingScenePaths, state.writtenFullPaths);
    throw error;
  }
}
