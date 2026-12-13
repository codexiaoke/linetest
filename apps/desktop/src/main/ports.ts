import { randomUUID } from 'node:crypto';
import {
  PreviewBranches,
  DEFAULT_WORK_VISUAL_THEME,
  EditProposalSchema,
  ModificationCardSchema,
  ProjectedWorkSchema,
  TICKS_PER_SECOND,
  WorkDocumentSchema,
  type AspectRatio,
  type HtmlLayout,
  type EditProposal,
  type ModificationCard,
  type ResolvedTimeline,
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
/** 离屏抽帧只使用作品画幅与显式帧号。宿主超时或取消时实现须停止并释放窗口。 */
export interface FrameInspectorPort {
  inspect(
    work: WorkDocument,
    input: ReturnType<typeof PreviewBranches.frames.input.parse>,
    signal: AbortSignal,
    workDirectory?: string,
  ): Promise<ReturnType<typeof PreviewBranches.frames.output.parse>>;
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
    surface: FrameSurface,
    compiledSource: string,
    work: WorkDocument,
    workDirectory: string,
    signal: AbortSignal,
  ) => Promise<void>;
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

/** 正式作品内核适配器，接入完整的语义锚点解析、25 条命令、修改卡调参与定稿锁核验。 */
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

function applyBasic(work: ProjectedWork, commands: readonly WorkCommand[]) {
  const next = structuredClone(work);
  for (const cmd of commands) {
    if (cmd.type !== 'lock_clip' && cmd.type !== 'unlock_clip' && touchesLock(next, cmd))
      throw new Error('定稿锁阻挡了修改');
    const clips = next.tracks.flatMap((t) => t.clips);
    const clip = 'clipId' in cmd ? clips.find((c) => c.id === cmd.clipId) : undefined;
    const track = 'trackId' in cmd ? next.tracks.find((t) => t.id === cmd.trackId) : undefined;
    const requireClip = () => {
      if (!clip) throw new Error('片段不存在');
      return clip;
    };
    switch (cmd.type) {
      case 'set_visual_theme':
        next.visualTheme = cmd.visualTheme;
        break;
      case 'set_aspect_ratio':
        next.aspectRatio = cmd.aspectRatio;
        break;
      case 'add_clip':
        if (!track) throw new Error('轨道不存在');
        track.clips.push(cmd.clip);
        break;
      case 'add_take':
        requireClip().takes.push(cmd.take);
        break;
      case 'switch_take':
        requireClip().activeTakeId = cmd.takeId;
        break;
      case 'add_effect':
        requireClip().effects.push(cmd.effect);
        break;
      case 'add_transition':
        next.transitions.push(cmd.transition);
        break;
      case 'move_clip': {
        const moving = requireClip(),
          source = next.tracks.find((t) => t.clips.includes(moving));
        if (!source || !track) throw new Error('移动轨道不存在');
        const duration = moving.range.endTick - moving.range.startTick;
        moving.range = { startTick: cmd.startTick, endTick: cmd.startTick + duration };
        if (source !== track) {
          source.clips = source.clips.filter((c) => c !== moving);
          track.clips.push(moving);
        }
        break;
      }
      case 'trim_clip':
        requireClip().range = cmd.range;
        break;
      case 'lock_clip':
      case 'unlock_clip': {
        const locks = requireClip().locks;
        if (cmd.elementId) {
          const ids = new Set(locks.elementIds);
          if (cmd.type === 'lock_clip') ids.add(cmd.elementId);
          else ids.delete(cmd.elementId);
          locks.elementIds = [...ids];
        } else locks.locked = cmd.type === 'lock_clip';
        break;
      }
      default:
        throw new Error('此编辑命令需要接入完整作品内核：' + cmd.type);
    }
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
