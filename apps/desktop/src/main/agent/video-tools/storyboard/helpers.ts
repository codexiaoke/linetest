import { randomUUID } from 'node:crypto';
import {
  AutoEditBranches,
  BGM_PRESET_CATALOG,
  ClipSchema,
  CustomSceneSchema,
  findBuiltinStyleKit,
  isBuiltinHtmlTemplateId,
  isSceneTemplateId,
  resolveLegacyPackStyleKitId,
  TICKS_PER_SECOND,
  type ClipPayload,
  type DirectorPackId,
  type ProposedCommand,
  type StyleKit,
  type TemplateId,
  type TickRange,
  type Track,
  type WorkDocument,
} from '@linetest/contracts';
import { compileCustomSceneModule, type ContainerLayout } from '@linetest/scene-runtime';
import { availableAudioTrack, synthesizeBgmPreset } from '../../../domains/speech/index.js';
import { buildBuiltinHtmlTemplate, buildWorkTemplate } from '../../../domains/templates/index.js';
import { workPath } from '../../../infra/acp-policy.js';
import { createFileAtomic } from '../../../infra/atomic-fs.js';
import { transpileCustomSceneSource } from '../../../infra/media/custom-scene-compiler.js';
import { nextStagingPath, type ToolContext } from '../tool-context.js';

export type StoryboardInput = ReturnType<typeof AutoEditBranches.storyboard_draft.input.parse>;
export type StoryboardScene = StoryboardInput['scenes'][number];
type CustomScene = Extract<ClipPayload, { kind: 'custom_scene' }>;

export interface DraftBuildState {
  readonly trackPlan: WorkDocument;
  readonly occupied: { clipId: string; trackId: string; range: TickRange }[];
  readonly commands: ProposedCommand[];
  readonly stagingScenePaths: string[];
  readonly writtenFullPaths: string[];
  readonly audioDrafts: Map<string, Buffer>;
  readonly disabledZooms: Set<string>;
  readonly createdMainClipIds: string[];
  readonly createdOverlayClipIds: string[];
  readonly createdVoiceClipIds: string[];
}

export interface ResolvedDraftStyle {
  readonly styleKit: StyleKit;
  readonly blueprintId?: TemplateId;
  readonly legacyPackId?: DirectorPackId;
}

function resolveStyleKitId(ctx: ToolContext, input: StoryboardInput): TemplateId {
  if (input.styleKitId) return input.styleKitId;
  if (input.blueprintId) {
    const bp = ctx.services.templates?.resolveBlueprint?.(input.blueprintId);
    if (!bp) throw new Error('找不到指定成片配方：' + input.blueprintId);
    return bp.defaultStyleKitId;
  }
  if (input.packId) return resolveLegacyPackStyleKitId(input.packId);
  throw new Error('请提供有效的 styleKitId 或 blueprintId');
}

/** 统一解析粗剪风格：显式 styleKitId → 配方默认风格 → 历史 packId 兼容映射。 */
export function resolveDraftStyle(ctx: ToolContext, input: StoryboardInput): ResolvedDraftStyle {
  const styleId = resolveStyleKitId(ctx, input);
  const styleKit = ctx.services.templates?.resolveStyleKit(styleId) ?? findBuiltinStyleKit(styleId);
  if (!styleKit) throw new Error('找不到指定风格包：' + styleId);
  return {
    styleKit,
    ...(input.blueprintId ? { blueprintId: input.blueprintId } : {}),
    ...(input.packId ? { legacyPackId: input.packId } : {}),
  };
}

export function ensureStoryboardTrack(
  state: DraftBuildState,
  kind: 'main' | 'voice' | 'overlay',
  title: string,
): Track {
  const existing = state.trackPlan.tracks.find((t) => t.kind === kind);
  if (existing) return existing;
  const created: Track = { id: randomUUID(), kind, title, clips: [] };
  state.trackPlan.tracks.push(created);
  state.commands.push({ type: 'add_track', track: { id: created.id, kind, title } });
  return created;
}

/** 为叠加层分配不与现有片段时间重叠的叠加轨，避免同轨重叠或覆盖已有包装。 */
export function allocateOverlayTrack(state: DraftBuildState, range: TickRange): Track {
  for (const track of state.trackPlan.tracks) {
    if (track.kind !== 'overlay') continue;
    const collides = state.occupied.some(
      (item) =>
        item.trackId === track.id &&
        item.range.startTick < range.endTick &&
        item.range.endTick > range.startTick,
    );
    if (!collides) return track;
  }
  const created: Track = { id: randomUUID(), kind: 'overlay', title: '叠加层', clips: [] };
  state.trackPlan.tracks.push(created);
  state.commands.push({
    type: 'add_track',
    track: { id: created.id, kind: 'overlay', title: '叠加层' },
  });
  return created;
}

function buildTemplateSource(
  ctx: ToolContext,
  templateId: TemplateId,
  props: Readonly<Record<string, unknown>> | undefined,
  title: string,
) {
  const { work, services } = ctx;
  if (services.templates?.materializeComponent) {
    const built = services.templates.materializeComponent({
      templateId,
      clipTitle: title,
      ...(props ? { props } : {}),
      ...(work.variables ? { variables: work.variables } : {}),
    });
    return {
      runtime: built.runtime,
      code: built.source,
      storedProps: CustomSceneSchema.shape.props.parse(built.props),
      durationTicks: built.durationTicks,
      takeLabel: services.templates.resolveComponent?.(templateId)?.name ?? title,
      layout: built.layout,
    };
  }
  if (isBuiltinHtmlTemplateId(templateId)) {
    const built = buildBuiltinHtmlTemplate(templateId, props);
    return {
      runtime: built.runtime,
      code: built.source,
      storedProps: built.props,
      durationTicks: built.durationTicks,
      takeLabel: title,
      layout: undefined as ContainerLayout | undefined,
    };
  }
  if (isSceneTemplateId(templateId)) {
    const built = buildWorkTemplate(
      templateId,
      props ? CustomSceneSchema.shape.props.parse(props) : undefined,
      work.variables,
      title,
    );
    return {
      runtime: built.meta.runtime,
      code: built.code,
      storedProps: built.storedProps,
      durationTicks: built.meta.durationTicks,
      takeLabel: built.meta.label,
      layout: 'layout' in built ? built.layout : undefined,
    };
  }
  throw new Error('尚未接入该画件模板：' + templateId);
}

/** 通过统一注册表物化任意活跃画件（HTML / Canvas / Three / 用户画件），写入暂存并做沙箱编译校验。 */
export function materializeDraftTemplate(
  ctx: ToolContext,
  state: DraftBuildState,
  input: {
    readonly templateId: TemplateId;
    readonly props?: Readonly<Record<string, unknown>> | undefined;
    readonly title: string;
  },
): {
  readonly payload: CustomScene;
  readonly takeLabel: string;
  readonly durationTicks: number;
  readonly layout?: ContainerLayout | undefined;
} {
  const { editor } = ctx;
  const built = buildTemplateSource(ctx, input.templateId, input.props, input.title);
  const stagingPath = nextStagingPath(editor, `${input.templateId}-${randomUUID().slice(0, 8)}.ts`);
  const transpiled = transpileCustomSceneSource(built.code, stagingPath, built.runtime);
  compileCustomSceneModule(transpiled, built.runtime);
  const fullPath = workPath(editor.repo.directory, stagingPath);
  createFileAtomic(fullPath, built.code);
  state.writtenFullPaths.push(fullPath);
  state.stagingScenePaths.push(stagingPath);
  return {
    takeLabel: built.takeLabel,
    durationTicks: built.durationTicks,
    layout: built.layout,
    payload: {
      kind: 'custom_scene',
      path: stagingPath,
      runtime: built.runtime,
      templateId: input.templateId,
      props: built.storedProps,
    },
  };
}

export function computeSceneDurationTicks(
  scene: StoryboardScene,
  styleKit: StyleKit,
  templateDurationTicks?: number,
): number {
  if (scene.durationSec !== undefined) return Math.round(scene.durationSec * TICKS_PER_SECOND);
  if (scene.narration) {
    const chars = scene.narration.replace(/\*\*|\s+/g, '').length;
    const estSec = Math.max(
      2.5,
      Math.min(14, (chars / styleKit.pacing.silentReadingCpm) * 60 + 0.6),
    );
    return Math.round(estSec * TICKS_PER_SECOND);
  }
  if (templateDurationTicks !== undefined) return templateDurationTicks;
  return Math.round(styleKit.pacing.beatSeconds * TICKS_PER_SECOND);
}

/** 按风格转场调色板交替排布切点，避免相邻多幕机械重复同一种转场。 */
export function maybeAppendSceneTransition(
  state: DraftBuildState,
  styleKit: StyleKit,
  pair: {
    readonly prevMainClipId?: string | undefined;
    readonly prevDurationTicks: number;
    readonly mainClipId: string;
    readonly durationTicks: number;
    readonly index: number;
  },
): void {
  if (!pair.prevMainClipId) return;
  const palette = styleKit.transitionPalette?.length
    ? styleKit.transitionPalette
    : [styleKit.preferredTransition];
  const pick = palette[pair.index % palette.length] ?? styleKit.preferredTransition;
  if (pick.type === 'cut' || pick.durationTicks <= 0) return;
  const maxSafeDur = Math.floor(Math.min(pair.prevDurationTicks, pair.durationTicks) / 3);
  const transitionDuration = Math.min(pick.durationTicks, maxSafeDur);
  if (transitionDuration < 6000) return;
  state.commands.push({
    type: 'add_transition',
    transition: {
      id: randomUUID(),
      fromClipId: pair.prevMainClipId,
      toClipId: pair.mainClipId,
      kind: pick.type,
      durationTicks: transitionDuration,
    },
  });
}

export function appendStyleBgm(
  state: DraftBuildState,
  styleKit: StyleKit,
  bgmRange: TickRange,
): void {
  const bgm = synthesizeBgmPreset(styleKit.audioPackage.bgmPresetId);
  const bgmLabel =
    BGM_PRESET_CATALOG.find(({ id }) => id === styleKit.audioPackage.bgmPresetId)?.label ?? '底乐';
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
  state.commands.push({
    type: 'add_clip',
    trackId: audioTrack.id,
    clip: ClipSchema.parse({
      id: randomUUID(),
      title: bgmLabel,
      activeTakeId: 'original',
      range: bgmRange,
      takes: [
        {
          id: 'original',
          label: bgmLabel,
          payload: {
            kind: 'media',
            assetId: draftAssetId,
            stream: 'audio',
            playback: { mode: 'play', speed: 1, reverse: false, loop: true },
          },
        },
      ],
      effects: [
        {
          id: randomUUID(),
          kind: 'gain',
          range: { startTick: 0, endTick: bgmDuration },
          gainDb: styleKit.audioPackage.bgmGainDb,
          ...(fadeIn > 0 ? { fadeInTicks: fadeIn } : {}),
          ...(fadeOut > 0 ? { fadeOutTicks: fadeOut } : {}),
        },
      ],
    }),
  });
}

export function trackEndTick(
  occupied: DraftBuildState['occupied'],
  trackId: string | undefined,
): number {
  if (!trackId) return 0;
  return occupied
    .filter((clip) => clip.trackId === trackId)
    .reduce((end, clip) => Math.max(end, clip.range.endTick), 0);
}
