import { randomUUID } from 'node:crypto';
import {
  DEFAULT_WORK_VISUAL_THEME,
  EditProposalSchema,
  IMAGE_INPUT_NOTICE,
  LayoutIssueSchema,
  ModificationCardSchema,
  ProjectedWorkSchema,
  TICKS_PER_SECOND,
  WorkDocumentSchema,
  type AspectRatio,
  type EditProposal,
  type FrameImage,
  type FrameIndex,
  type HtmlLayout,
  type ModificationCard,
  type MotionInspection,
  type MotionTrace,
  type ResolvedTimeline,
  type VideoToolInput,
  type VideoToolOutput,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import {
  createModificationCard,
  executeProjectedCommand,
  resolveTimeline,
  tuneModificationCard,
  type CommandOptions,
  type ProjectedWork,
} from '@linetest/core';
import type { FrameSurface, FrameViewport, HtmlLayoutProbe } from '@linetest/scene-runtime';

/** 内核端口同步执行，不得就地修改入参。传入正式作品，返回新作品或单卡投影；锁冲突须在每次提案和审阅时重算。 */
export interface WorkDomainPort {
  create(title: string, aspectRatio: AspectRatio): WorkDocument;
  resolve(work: ProjectedWork): ResolvedTimeline;
  apply(
    work: ProjectedWork,
    commands: readonly WorkCommand[],
    options?: CommandOptions,
  ): ProjectedWork;
  propose(work: WorkDocument, proposal: EditProposal): ModificationCard;
  tune(
    work: WorkDocument,
    card: ModificationCard,
    paramId: string,
    value: string | number | boolean,
  ): ModificationCard;
}
/** 离屏单帧冒烟渲染校验参数对象，供画布与三维暂存脚本校验复用。 */
export interface SmokeRenderSurfaceRequest {
  readonly surface: FrameSurface;
  readonly compiledSource: string;
  readonly work: WorkDocument;
  readonly workDirectory: string;
  readonly signal: AbortSignal;
}

/** 单帧排版及素材解码诊断项。 */
export type FrameInspectionIssue = Omit<ReturnType<typeof LayoutIssueSchema.parse>, 'kind'> & {
  kind:
    | ReturnType<typeof LayoutIssueSchema.parse>['kind']
    | 'media_decode_failed'
    | 'transition_fallback'
    | 'blurry_3d_scale';
};

/** 离屏按帧号抽检入参。 */
export interface FrameInspectionInput {
  frameIndices: FrameIndex[];
  /** 各组选区依次消费 frameIndices 中的实际帧，同一帧可在不同组观察不同位置。 */
  sheets?:
    { frameCount: number; region?: VideoToolInput<'preview_canvas'>['region'] }[] | undefined;
  /** 裁切只影响发给模型的画面，诊断和时间码仍以原始帧为准。 */
  region?: VideoToolInput<'preview_canvas'>['region'];
  /** 只对指定的单帧生成截图对照图，截图必须来自同一作品投影。 */
  compareWith?: VideoToolInput<'preview_canvas'>['compareWith'];
  aspectRatio?: AspectRatio | undefined;
  cardId?: string | undefined;
  planId?: string | undefined;
}

/** 半开帧窗已按投影作品的帧率截断。暂存源码与分镜使用相同的只读投影。 */
export interface MotionInspectionInput {
  readonly startFrame: number;
  readonly endFrame: number;
  readonly clipId?: string | undefined;
  readonly aspectRatio: AspectRatio;
  readonly directory: string;
  readonly stagedSources?: ReadonlyMap<string, string> | undefined;
}

/** 离屏按帧号抽检结果。 */
export interface FrameInspectionResult {
  frames: {
    frameIndex: FrameIndex;
    image?: FrameImage | undefined;
    issues: FrameInspectionIssue[];
  }[];
  imageNotice?: typeof IMAGE_INPUT_NOTICE | undefined;
  contactSheet?: FrameImage | undefined;
  motionTrace?: MotionTrace | undefined;
  /** 批量预览与单张拼图互斥，顺序与请求中的分组一致。 */
  sheets?: (NonNullable<FrameInspectionInput['sheets']>[number] & {
    image: FrameImage;
    motionTrace?: MotionTrace | undefined;
  })[];
  templateNotice?: string | undefined;
}

/** 离屏抽帧只使用作品画幅与显式帧号。宿主超时或取消时实现须停止并释放窗口。 */
export interface FrameInspectorPort {
  inspect(
    work: WorkDocument,
    input: FrameInspectionInput,
    signal: AbortSignal,
    workDirectory?: string,
  ): Promise<FrameInspectionResult>;
  /** 只返回逐帧检测的事件、局部闪断与节奏参考，帧窗与耗时由调用方统一记录。 */
  inspectMotion?(
    work: WorkDocument,
    input: MotionInspectionInput,
    signal: AbortSignal,
  ): Promise<Pick<MotionInspection, 'jumps' | 'cuts' | 'localFlashes' | 'pacing'>>;
  /** 仅测量宿主净化过的界面，试跑和预览复用同一份离屏布局。 */
  measureHtml?(
    source: string,
    view: FrameViewport,
    probe: HtmlLayoutProbe,
    signal: AbortSignal,
  ): Promise<HtmlLayout | null>;
  /** 离开作品时释放专用测量窗口和几何缓存。 */
  clearHtmlLayouts?(): void;
  /** 将已核验的静态图片转成白底 JPEG，宽高仍为原图像素。 */
  inspectImage?(
    bytes: Uint8Array,
    signal: AbortSignal,
  ): Promise<{ width: number; height: number; data: string }>;
  /** 可选：在离屏浏览器中对 Canvas 2D / Three.js 暂存脚本做真实单帧冒烟渲染校验。 */
  smokeRenderSurface?: (
    request: SmokeRenderSurfaceRequest,
  ) => Promise<void | VideoToolOutput<'write_scene'>['diagnostics']>;
}
/** 未装配离屏渲染器时明确返回失败，避免伪造帧图。 */
export const unavailableFrames: FrameInspectorPort = {
  async inspect() {
    throw new Error('离屏抽帧尚未接通');
  },
};

function createEmptyWork(title: string, aspectRatio: AspectRatio): WorkDocument {
  return WorkDocumentSchema.parse({
    schemaVersion: 1,
    metadata: { id: randomUUID(), title, createdAt: new Date().toISOString() },
    aspectRatio,
    fps: { numerator: 30, denominator: 1 },
    visualTheme: DEFAULT_WORK_VISUAL_THEME,
    tracks: [
      ['main', '主画面'],
      ['overlay', '叠加层'],
      ['cue', '台词与节点'],
      ['voice', '人声'],
      ['audio', '音效与音乐'],
    ].map(([kind, trackTitle]) => ({ id: kind, kind, title: trackTitle, clips: [] })),
    annotations: [],
    assets: [],
    transitions: [],
  });
}

/** 正式作品内核适配器，接入语义锚点解析、领域命令、修改卡调参与定稿锁核验。 */
export const coreDomain: WorkDomainPort = {
  create: createEmptyWork,
  resolve: resolveTimeline,
  apply(work, commands, options) {
    return commands.reduce(
      (draft, cmd, index) =>
        executeProjectedCommand(draft, cmd, options, index === commands.length - 1),
      work,
    );
  },
  propose(work, proposal) {
    return createModificationCard(work, randomUUID(), proposal);
  },
  tune(work, card, paramId, value) {
    return tuneModificationCard(work, card, paramId, value);
  },
};

function toggleBasicLock(
  locks: ProjectedWork['tracks'][number]['clips'][number]['locks'],
  type: 'lock_clip' | 'unlock_clip',
  elementId?: string,
) {
  if (!elementId) {
    locks.locked = type === 'lock_clip';
    return;
  }
  const ids = new Set(locks.elementIds);
  if (type === 'lock_clip') ids.add(elementId);
  else ids.delete(elementId);
  locks.elementIds = [...ids];
}

function moveBasicClip(
  next: ProjectedWork,
  clip: ProjectedWork['tracks'][number]['clips'][number],
  targetTrack: ProjectedWork['tracks'][number] | undefined,
  startTick: number,
) {
  const source = next.tracks.find((t) => t.clips.includes(clip));
  if (!source || !targetTrack) throw new Error('移动轨道不存在');
  const duration = clip.range.endTick - clip.range.startTick;
  clip.range = { startTick, endTick: startTick + duration };
  if (source !== targetTrack) {
    source.clips = source.clips.filter((c) => c !== clip);
    targetTrack.clips.push(clip);
  }
}

function applyBasicCommand(next: ProjectedWork, cmd: WorkCommand) {
  const clips = next.tracks.flatMap((t) => t.clips);
  const clip = 'clipId' in cmd ? clips.find((c) => c.id === cmd.clipId) : undefined;
  const targetTrack = (id: string) => next.tracks.find((track) => track.id === id);
  const requireClip = () => {
    if (!clip) throw new Error('片段不存在');
    return clip;
  };
  switch (cmd.type) {
    case 'apply_style_kit':
      // 换肤会间接影响字幕和混音，测试适配器也必须走内核的定稿检查。
      Object.assign(next, executeProjectedCommand(next, cmd));
      return;
    case 'set_visual_theme':
      next.visualTheme = cmd.visualTheme;
      return;
    case 'set_aspect_ratio':
      next.aspectRatio = cmd.aspectRatio;
      return;
    case 'add_clip': {
      const track = targetTrack(cmd.trackId);
      if (!track) throw new Error('轨道不存在');
      track.clips.push(cmd.clip);
      return;
    }
    case 'add_take':
      requireClip().takes.push(cmd.take);
      return;
    case 'switch_take':
      requireClip().activeTakeId = cmd.takeId;
      return;
    case 'add_effect':
      requireClip().effects.push(cmd.effect);
      return;
    case 'add_transition':
      next.transitions.push(cmd.transition);
      return;
    case 'move_clip':
      moveBasicClip(next, requireClip(), targetTrack(cmd.trackId), cmd.startTick);
      return;
    case 'trim_clip':
      requireClip().range = cmd.range;
      return;
    case 'lock_clip':
    case 'unlock_clip':
      toggleBasicLock(requireClip().locks, cmd.type, cmd.elementId);
      return;
    default:
      throw new Error('此编辑命令需要接入完整作品内核：' + cmd.type);
  }
}

function applyBasic(work: ProjectedWork, commands: readonly WorkCommand[]) {
  const next = structuredClone(work);
  for (const cmd of commands) {
    if (cmd.type !== 'lock_clip' && cmd.type !== 'unlock_clip' && touchesLock(next, cmd))
      throw new Error('定稿锁阻挡了修改');
    applyBasicCommand(next, cmd);
  }
  return ProjectedWorkSchema.parse(next);
}
function touchesLock(work: ProjectedWork, cmd: WorkCommand) {
  const ids = new Set<string>();
  if ('clipId' in cmd) ids.add(cmd.clipId);
  if ('transition' in cmd) {
    ids.add(cmd.transition.fromClipId);
    ids.add(cmd.transition.toClipId);
  }
  if ('clip' in cmd) ids.add(cmd.clip.id);
  return work.tracks.some((t) =>
    t.clips.some(
      (c) =>
        (ids.has(c.id) || cmd.type === 'set_aspect_ratio') &&
        (c.locks.locked || c.locks.elementIds.length > 0),
    ),
  );
}
/** 仅供隔离单测使用的极简桩适配器；生产控制器默认装配 coreDomain。 */
export const basicDomain: WorkDomainPort = {
  create: createEmptyWork,
  resolve(work) {
    const toFrame = (tick: number) => {
      const denominator = BigInt(TICKS_PER_SECOND) * BigInt(work.fps.denominator);
      return Number((BigInt(tick) * BigInt(work.fps.numerator) + denominator - 1n) / denominator);
    };
    return {
      clips: work.tracks.flatMap((track) =>
        track.clips.map((clip) => {
          if (clip.anchor) throw new Error('语义锚点需接入作品内核');
          return {
            clipId: clip.id,
            trackId: track.id,
            range: clip.range,
            startFrame: toFrame(clip.range.startTick),
            endFrame: toFrame(clip.range.endTick),
          };
        }),
      ),
      unresolved: [],
    };
  },
  apply: applyBasic,
  propose(work, input) {
    const proposal = EditProposalSchema.parse(input);
    if (proposal.commands.some((cmd) => cmd.type === 'apply_style_kit')) {
      return coreDomain.propose(work, proposal);
    }
    const blocked = proposal.commands.some((cmd) => touchesLock(work, cmd));
    if (!blocked) applyBasic(work, proposal.commands);
    return ModificationCardSchema.parse({
      ...proposal,
      cardId: randomUUID(),
      status: blocked ? 'blocked_by_lock' : 'pending',
    });
  },
  tune(_work, card, paramId, value) {
    const next = structuredClone(card);
    const param = next.tunableParams.find((p) => p.id === paramId);
    if (!param) throw new Error('控件不存在');
    let parent: unknown = next.commands[param.commandIndex];
    for (const key of param.fieldPath.slice(0, -1)) {
      if (!parent || typeof parent !== 'object' || !Object.hasOwn(parent, key))
        throw new Error('控件绑定已失效');
      parent = Reflect.get(parent, key);
    }
    const key = param.fieldPath.at(-1);
    if (!parent || typeof parent !== 'object' || key === undefined || !Object.hasOwn(parent, key))
      throw new Error('控件绑定已失效');
    Reflect.set(parent, key, value);
    param.value = value;
    return ModificationCardSchema.parse(next);
  },
};
