import { randomUUID } from 'node:crypto';
import {
  isContainerTemplateId,
  type Clip,
  type CustomScene,
  type ProposedCommand,
  type ResolvedTimeline,
  type TickRange,
  type Track,
  type VideoToolInput,
  type WorkDocument,
} from '@linetest/contracts';
import { tickRangeToFrameBounds } from '@linetest/core';
import { containerLayout, type ContainerLayout } from '@linetest/scene-runtime';
import type { ToolContext } from '../tool-context.js';

type TemplateInput = Extract<VideoToolInput<'propose_scene'>, { kind: 'template' }>;

function resolveContainerTrack(tracks: readonly Track[], input: TemplateInput) {
  let target = tracks.findLast((t) => t.kind === 'overlay');
  if (input.trackId) target = tracks.find((t) => t.id === input.trackId);
  if (input.clipId) target = tracks.find((t) => t.clips.some((c) => c.id === input.clipId));
  if ((!target && (input.trackId || input.clipId)) || (target && target.kind !== 'overlay')) {
    throw new Error('素材容器只能放在叠加轨上，请指定叠加轨或省略 trackId');
  }
  const addTrack = target
    ? undefined
    : ({ id: randomUUID(), kind: 'overlay', title: '叠加层' } as const);
  return { target, addTrack };
}

function assertFullFrameContainer(existingFrame: Clip | undefined) {
  if (!existingFrame) return;
  // 原位替换沿用片段变换，缩放过的外框会与按全画幅计算的洞口错位。
  const landscape = existingFrame.transform;
  const portrait = { ...landscape, ...existingFrame.aspectOverrides['9:16'] };
  const isTransformed = (t: typeof landscape | typeof portrait) =>
    Boolean(
      t && (t.x || t.y || t.rotationDegrees || (t.width ?? 1) !== 1 || (t.height ?? 1) !== 1),
    );
  if (isTransformed(landscape) || isTransformed(portrait)) {
    throw new Error('原位替换需要全画幅容器，请先恢复目标片段的画面位置和大小');
  }
}

function resolveClipRange(timeline: ResolvedTimeline, clipId: string): TickRange {
  const item = timeline.clips.find((t) => t.clipId === clipId);
  if (!item || timeline.unresolved.some((t) => t.clipId === clipId)) {
    throw new Error('无法解析片段的时间：' + clipId);
  }
  return item.range;
}

function assertVisualMediaClip(work: WorkDocument, clip: Clip | undefined, clipId: string): Clip {
  const payload = clip?.takes.find((t) => t.id === clip.activeTakeId)?.payload;
  if (
    !clip ||
    payload?.kind !== 'media' ||
    payload.stream === 'audio' ||
    !work.assets.some((a) => a.id === payload.assetId && (a.kind === 'image' || a.kind === 'video'))
  ) {
    throw new Error('素材槽需要已有的视频或图片片段：' + clipId);
  }
  if (clip.locks.locked || clip.locks.elementIds.length) {
    throw new Error('素材片段「' + (clip.title || clipId) + '」已定稿，无法放进容器');
  }
  return clip;
}

function validateContainerOverlap(
  work: WorkDocument,
  ranges: readonly TickRange[],
  bounds: { startTick: number; endTick: number },
) {
  // 按锚点解析后的半开区间判断，首尾相接的片段没有共同画面。
  const starts = ranges.map((r) => r.startTick);
  const ends = ranges.map((r) => r.endTick);
  if (Math.max(...starts) >= Math.min(...ends)) {
    throw new Error('素材片段时间不重叠，请先将它们对齐到同一时间段');
  }
  if (bounds.startTick >= Math.min(...ends) || bounds.endTick <= Math.max(...starts)) {
    throw new Error('容器与素材片段时间不重叠，请调整容器起点或时长');
  }
  // 即使相交了几个刻度，也可能没有任何一帧采到这段交集。
  const shared = tickRangeToFrameBounds(
    {
      startTick: Math.max(bounds.startTick, ...starts),
      endTick: Math.min(bounds.endTick, ...ends),
    },
    work.fps,
  );
  if (shared.startFrame >= shared.endFrame) {
    throw new Error('容器和素材的重叠区间没有共同画面帧，请延长重叠时间');
  }
}

function validatePictureInPictureOrder(input: TemplateInput, layers: readonly Clip[]) {
  if (input.templateId !== 'overlay_picture_in_picture' || !input.media) return;
  const [base, inset] = input.media.map((slot) => layers.findIndex((c) => c.id === slot.clipId));
  if (base === undefined || inset === undefined || base >= inset) {
    throw new Error('画中画的小窗会被主画面盖住，请把小窗片段放到主画面上方或调换素材顺序');
  }
}

function resolveContainerRange(
  input: TemplateInput,
  existing: TickRange | undefined,
  ranges: readonly TickRange[],
  anchorStartTick?: number,
) {
  const minStart = Math.min(...ranges.map((r) => r.startTick));
  const maxEnd = Math.max(...ranges.map((r) => r.endTick));
  const startTick = existing?.startTick ?? anchorStartTick ?? input.startTick ?? minStart;
  const durationTicks = input.durationTicks ?? maxEnd - minStart;
  const endTick = existing?.endTick ?? startTick + durationTicks;
  return { startTick, durationTicks, endTick };
}

/** 与合成器一致，主画在下，同类轨和同轨片段按作品数组的顺序从下往上叠放。 */
export function planContainer(
  { work, editor }: ToolContext,
  input: TemplateInput,
  layout: ContainerLayout,
  anchorStartTick?: number,
) {
  const { tracks } = work;
  const { target, addTrack } = resolveContainerTrack(tracks, input);
  const commands: ProposedCommand[] = [];
  const plan = { trackId: target?.id ?? addTrack?.id, addTrack, commands };
  if (!input.media) return { ...plan, startTick: undefined, durationTicks: undefined };

  const layers = [
    ...tracks.filter((t) => t.kind === 'main'),
    ...tracks.filter((t) => t.kind === 'overlay'),
  ].flatMap((t) => t.clips);
  const containerIndex = input.clipId
    ? layers.findIndex((c) => c.id === input.clipId)
    : layers.length;
  assertFullFrameContainer(layers[containerIndex]);
  const above = target
    ? tracks.slice(tracks.indexOf(target) + 1).filter((t) => t.kind === 'overlay')
    : [];
  const timeline = editor.domain.resolve(work);
  const ranges = input.media.map(({ clipId }, index) => {
    const clip = assertVisualMediaClip(
      work,
      layers.find((c) => c.id === clipId),
      clipId,
    );
    if (above.some((t) => t.clips.includes(clip)) || layers.indexOf(clip) >= containerIndex) {
      throw new Error('容器必须位于素材上方，请选择更上层的叠加轨');
    }
    commands.push(...placeMedia(clip, layout, index));
    return resolveClipRange(timeline, clipId);
  });
  validatePictureInPictureOrder(input, layers);
  const existing = input.clipId ? resolveClipRange(timeline, input.clipId) : undefined;
  const { startTick, durationTicks, endTick } = resolveContainerRange(
    input,
    existing,
    ranges,
    anchorStartTick,
  );
  validateContainerOverlap(work, ranges, { startTick, endTick });
  return { ...plan, startTick, durationTicks };
}

/** 变换只重设构图，两种画幅各自保留原裁切窗口，不改候选、取段、原声与特效。 */
export function placeMedia(clip: Clip, layout: ContainerLayout, index: number) {
  const commands: ProposedCommand[] = [];
  for (const aspectRatio of ['16:9', '9:16'] as const) {
    const rect = layout[aspectRatio][index];
    if (!rect) throw new Error('素材数量超出容器槽位');
    const crop =
      aspectRatio === '9:16'
        ? (clip.aspectOverrides['9:16']?.crop ?? clip.transform?.crop)
        : clip.transform?.crop;
    commands.push({
      type: 'set_transform',
      clipId: clip.id,
      aspectRatio,
      transform: {
        ...rect,
        fit: 'cover',
        rotationDegrees: 0,
        opacity: 1,
        blendMode: 'normal',
        ...(crop && { crop }),
      },
    });
  }
  return commands;
}

/** 刷新素材容器时同步生成已绑定素材的双画幅 set_transform；缺绑定或素材已锁时安全跳过。 */
export function planContainerRefreshBindings(
  work: WorkDocument,
  item: {
    readonly clipId: string;
    readonly clipTitle: string;
    readonly templateId: string;
    readonly payload: CustomScene;
  },
):
  | {
      readonly ok: true;
      readonly commands: ProposedCommand[];
      readonly mediaIds: readonly string[];
    }
  | {
      readonly ok: false;
      readonly reason: 'unbound_container' | 'locked';
      readonly message: string;
    } {
  const mediaIds = item.payload.containerMediaClipIds;
  if (!mediaIds?.length || !isContainerTemplateId(item.templateId)) {
    return {
      ok: false,
      reason: 'unbound_container',
      message: '旧版素材容器未记录绑定素材片段，为避免画面洞口错位已跳过自动刷新',
    };
  }
  const allClips = work.tracks.flatMap((track) => track.clips);
  const layout = containerLayout(item.templateId, item.payload.props);
  const commands: ProposedCommand[] = [];
  for (let i = 0; i < mediaIds.length; i += 1) {
    const clipId = mediaIds[i];
    const target = allClips.find((c) => c.id === clipId);
    if (!target) {
      return {
        ok: false,
        reason: 'unbound_container',
        message: `容器绑定的素材片段「${clipId}」已不存在，已跳过自动刷新`,
      };
    }
    if (target.locks.locked || target.locks.elementIds.length > 0) {
      return {
        ok: false,
        reason: 'locked',
        message: `容器绑定的素材片段「${target.title || target.id}」已被定稿锁定，已跳过模板刷新`,
      };
    }
    commands.push(...placeMedia(target, layout, i));
  }
  return { ok: true, commands, mediaIds };
}
