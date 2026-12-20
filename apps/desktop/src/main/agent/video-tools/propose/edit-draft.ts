import { randomUUID } from 'node:crypto';
import {
  ProposedCommandSchema,
  type WorkCommand,
  type ProposedCommand,
  type VideoToolInput,
  type WorkDocument,
  type TickRange,
  type TrackKind,
} from '@linetest/contracts';
import {
  allocateNonOverlappingTrack,
  blockedProposalDraft,
  resolveTimeline,
  resolveTrackAppendTick,
  secToTicks,
} from '@linetest/core';

/** 仅高层操作需要在同一工作草稿中按序展开。 */
export type TimelineOp = NonNullable<VideoToolInput<'edit_timeline'>['ops']>[number];

/** 画面先入草稿，抽取成功才按同一对区间生成旁白，避免无声视频留下空轨。 */
export interface SyncVoicePlacement {
  range: TickRange;
  sourceRange: TickRange;
  title: string;
  gainDb: number | undefined;
}

/** 只为后续操作推演位置，绝不以草稿代替编辑器提交。正式制卡仍逐条校验权限、锁和媒体。 */
export class EditDraft {
  readonly commands: ProposedCommand[] = [];
  readonly audioDrafts = new Map<string, Buffer>();
  readonly videoAudio = new Map<string, { enhanced: boolean; sync?: SyncVoicePlacement }>();
  readonly disabledZooms = new Set<string>();
  constructor(public work: WorkDocument) {}

  /** 先在副本推演整组命令，失败时不记入待提交列表。 */
  add(...commands: WorkCommand[]) {
    if (!commands.length) return;
    const edits = commands.map((command) => ProposedCommandSchema.parse(command));
    this.work = blockedProposalDraft(this.work, {
      commands: edits,
      summary: '编排',
      stagingScenePaths: [],
      tunableParams: [],
    });
    this.commands.push(...edits);
  }

  /** 有挂靠的片段以解析后的作品时间为准。 */
  target(clipId: string) {
    const track = this.work.tracks.find((t) => t.clips.some((c) => c.id === clipId));
    const clip = track?.clips.find((c) => c.id === clipId);
    if (!track || !clip) throw new Error('找不到目标片段：' + clipId);
    const range =
      resolveTimeline(this.work).clips.find((c) => c.clipId === clipId)?.range ?? clip.range;
    return { track, clip, range };
  }

  /** 移动时排除片段自身，避免原位变长也被判断为相撞。 */
  allocate(kind: TrackKind, range: TickRange, preferredTrackId?: string, except?: string) {
    const work = except
      ? {
          ...this.work,
          tracks: this.work.tracks.map((t) => ({
            ...t,
            clips: t.clips.filter((c) => c.id !== except),
          })),
        }
      : this.work;
    const { trackId, addTrackCommand } = allocateNonOverlappingTrack({
      work,
      kind,
      range,
      ...(preferredTrackId && { preferredTrackId }),
      idFactory: randomUUID,
    });
    if (addTrackCommand) this.add(addTrackCommand);
    return trackId;
  }

  private destination(track: string) {
    const preferred =
      this.work.tracks.find((t) => t.id === track) ??
      this.work.tracks.find((t) => t.kind === track);
    const kind = preferred?.kind ?? track;
    if (
      kind !== 'main' &&
      kind !== 'overlay' &&
      kind !== 'voice' &&
      kind !== 'audio' &&
      kind !== 'cue'
    )
      throw new Error('找不到目标轨道：' + track);
    return { preferred, kind } as const;
  }

  /** 叠加默认从零开始，主画、旁白和音频默认顺接指定轨道。 */
  place(track: string, atSec: number | undefined, duration: number) {
    const { preferred, kind } = this.destination(track);
    const startTick =
      atSec !== undefined
        ? secToTicks(atSec)
        : kind === 'overlay' || !preferred
          ? 0
          : resolveTrackAppendTick(this.work, preferred.id);
    const range = { startTick, endTick: startTick + duration };
    const trackId = this.allocate(kind, range, preferred?.id);
    return { trackId, range };
  }

  /** 移动后按新的绝对范围裁剪，避免旧起点参与二次换算。 */
  adjust(
    clipId: string,
    input: { track?: string | undefined; atSec?: number | undefined },
    duration?: number,
    closeGap = false,
  ) {
    const { track, range } = this.target(clipId);
    const startTick = input.atSec === undefined ? range.startTick : secToTicks(input.atSec);
    const next = { startTick, endTick: startTick + (duration ?? range.endTick - range.startTick) };
    let trackId = track.id;
    if (input.track) {
      const { preferred: to, kind } = this.destination(input.track);
      if (kind !== track.kind && !(isVisual(track.kind) && isVisual(kind)))
        throw new Error('片段与目标轨道类型不匹配');
      trackId = this.allocate(kind, next, to?.id, clipId);
    }
    if (trackId !== track.id || range.startTick !== startTick)
      this.add({ type: 'move_clip', clipId, trackId, startTick });
    if (duration !== undefined && duration !== range.endTick - range.startTick)
      this.add({ type: 'trim_clip', clipId, range: next, ...(closeGap && { closeGap }) });
    return { trackId, range: next };
  }
}

/** 主画和叠加可互移，声音与提示有独立的轨道约束。 */
export function isVisual(kind: TrackKind) {
  return kind === 'main' || kind === 'overlay';
}
