import { randomUUID } from 'node:crypto';
import {
  withoutNarrationAudio,
  type Clip,
  type Take,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { planNarrationRetime } from '@linetest/core';
import type { WorkEditorReadPort } from '../../../infra/editor-ports.js';
import type { WorkDomainPort } from '../../../infra/ports.js';
import type { GenerateNarrationOptions } from './narration-archive.js';
import { assertNarrationTrackClear } from './narration-drafts-domain.js';

/** 重配和补录共用候选切换，缩短新版本时保留旧版本完整词表。 */
export function narrationCommands(
  clip: Clip,
  replacement: Take,
  retime: WorkCommand[],
): WorkCommand[] {
  const clipId = clip.id;
  const keepPrevious = replacement.id !== clip.activeTakeId;
  const add: WorkCommand = { type: 'add_take', clipId, take: replacement };
  const adopt: WorkCommand = { type: 'switch_take', clipId, takeId: replacement.id };
  if (keepPrevious) return [add, adopt, ...retime];

  const temporary = { ...replacement, id: randomUUID() };
  // 排时裁切会改写候选的局部词表。先以新词锚执行排时，再完整放回旧候选。
  const commands: WorkCommand[] = [
    { type: 'add_take', clipId, take: temporary },
    { type: 'switch_take', clipId, takeId: temporary.id },
    ...clip.takes.map((take) => ({ type: 'remove_take' as const, clipId, takeId: take.id })),
    ...retime,
  ];
  for (const take of clip.takes) {
    commands.push(take.id === replacement.id ? add : { type: 'add_take', clipId, take });
  }
  commands.push(adopt, { type: 'remove_take', clipId, takeId: temporary.id });
  return commands;
}

export function narrationTargets(work: WorkDocument) {
  return work.tracks
    .filter((track) => track.kind === 'voice')
    .flatMap((track) => track.clips)
    .flatMap((clip) => {
      const take = clip.takes.find((item) => item.id === clip.activeTakeId);
      return take?.payload.kind === 'narration' ? [{ clip, take, payload: take.payload }] : [];
    });
}

export function narrationTarget(work: WorkDocument, clipId: string) {
  const target = narrationTargets(work).find(({ clip }) => clip.id === clipId);
  if (!target) throw new Error('请选择人声轨上的旁白片段：' + clipId);
  return target;
}

/** 旁白排时输入参数。 */
export interface RetimeNarrationOptions {
  editor: WorkEditorReadPort;
  clip: Clip;
  replacement: Take;
  durationTicks: number;
  options: GenerateNarrationOptions;
  work?: WorkDocument | undefined;
}

interface RetimeRunner {
  draft: () => WorkDocument;
  resolved: () => Map<string, { startTick: number; endTick: number }>;
  add: (command: WorkCommand) => void;
  move: (clipId: string, startTick: number) => void;
  commands: WorkCommand[];
}

function createRetimeRunner(
  domain: WorkDomainPort,
  initial: WorkDocument,
  trackId: string,
): RetimeRunner {
  let draft = initial;
  const commands: WorkCommand[] = [];
  const positions = () =>
    new Map(domain.resolve(draft).clips.map(({ clipId, range }) => [clipId, range]));
  let resolved = positions();
  const add = (command: WorkCommand) => {
    draft = domain.apply(draft, [command]);
    resolved = positions();
    commands.push(command);
  };
  return {
    draft: () => draft,
    resolved: () => resolved,
    add,
    move: (clipId, startTick) => add({ type: 'move_clip', clipId, trackId, startTick }),
    commands,
  };
}

function applyRetimePlan(
  runner: RetimeRunner,
  target: { clipId: string; startTick: number; endTick: number },
  durationTicks: number,
  options: GenerateNarrationOptions,
): void {
  const plan = planNarrationRetime(
    runner.draft(),
    target.clipId,
    durationTicks,
    options.retimeStrategy ?? 'compress_gaps',
  );
  if (plan.blockedByLockedClipIds.length) {
    throw new Error('旁白排时受定稿锁阻挡：' + plan.blockedByLockedClipIds.join('、'));
  }
  const oldDuration = target.endTick - target.startTick;
  const trimTarget: WorkCommand | undefined =
    oldDuration === durationTicks
      ? undefined
      : {
          type: 'trim_clip',
          clipId: target.clipId,
          range: { startTick: target.startTick, endTick: target.startTick + durationTicks },
        };
  // 缩短时先裁短目标再前移后续片段，变长时先顺延后续片段再延展目标，全过程同轨零瞬态重叠。
  if (trimTarget && durationTicks < oldDuration) runner.add(trimTarget);
  for (const command of plan.commands) runner.add(command);
  if (trimTarget && durationTicks > oldDuration) runner.add(trimTarget);
}

function resolveAnchorCollisions(
  runner: RetimeRunner,
  following: readonly { clipId: string; range: { startTick: number; endTick: number } }[],
  nextBoundary: number,
): void {
  const starts = new Map<string, number>();
  let nextStart = nextBoundary;
  for (const { clipId, range: oldRange } of following) {
    const range = runner.resolved().get(clipId) ?? oldRange;
    const start = Math.max(range.startTick, nextStart);
    starts.set(clipId, start);
    nextStart = start + (range.endTick - range.startTick);
  }
  // 先调整锚点目标，跟随者最后使用新的绝对位置，防止一次位移被叠加。
  const anchors = new Map(
    runner
      .draft()
      .tracks.flatMap(({ clips }) =>
        clips.map(({ id, anchor }) => [id, anchor?.targetClipId] as const),
      ),
  );
  const placed = new Set<string>();
  function place(clipId: string) {
    if (placed.has(clipId)) return;
    placed.add(clipId);
    const anchor = anchors.get(clipId);
    if (anchor) place(anchor);
    const desired = starts.get(clipId);
    if (desired !== undefined && runner.resolved().get(clipId)?.startTick !== desired) {
      runner.move(clipId, desired);
    }
  }
  for (const id of starts.keys()) place(id);
}

/** 先采用新词表再试排。最终按原有句序消除新词锚造成的额外碰撞。 */
export function retimeNarration(input: RetimeNarrationOptions): WorkCommand[] {
  const { editor, clip, replacement, durationTicks, options } = input;
  const work = input.work ?? editor.repo.work;
  if (options.retimeCommands && !options.retimeStrategy) {
    return clip.range.endTick - clip.range.startTick === durationTicks
      ? []
      : options.retimeCommands(clip.id, durationTicks);
  }
  const { domain } = editor;
  const before = domain.resolve(work).clips;
  const target = before.find(({ clipId }) => clipId === clip.id);
  if (!target || replacement.payload.kind !== 'narration')
    throw new Error('请选择人声轨上的旁白片段');
  const {
    trackId,
    range: { startTick, endTick },
  } = target;
  const following = before
    .filter(
      (entry) =>
        entry.trackId === trackId && entry.clipId !== clip.id && entry.range.startTick >= startTick,
    )
    .sort((a, b) => a.range.startTick - b.range.startTick);
  const candidate = {
    ...replacement,
    id: replacement.id === clip.activeTakeId ? randomUUID() : replacement.id,
    payload: withoutNarrationAudio(replacement.payload),
  };
  let initialDraft = domain.apply(work, [{ type: 'add_take', clipId: clip.id, take: candidate }]);
  initialDraft = domain.apply(initialDraft, [
    { type: 'switch_take', clipId: clip.id, takeId: candidate.id },
  ]);
  const runner = createRetimeRunner(domain, initialDraft, trackId);
  // 旧词锚可能把原本在后面的句子移到目标之前，先恢复其排时顺序。
  for (const { clipId } of following) {
    if ((runner.resolved().get(clipId)?.startTick ?? startTick) < startTick)
      runner.move(clipId, startTick);
  }
  applyRetimePlan(runner, { clipId: clip.id, startTick, endTick }, durationTicks, options);
  resolveAnchorCollisions(runner, following, startTick + durationTicks);
  assertNarrationTrackClear(domain.resolve(runner.draft()), new Set([clip.id]));
  return runner.commands;
}
