import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { WorkView } from '../../../shared/model';

type ModificationCard = Extract<
  WorkbenchSnapshot['session']['messages'][number]['items'][number],
  { kind: 'modification' }
>['card'];

function findModificationCard(
  snapshot: WorkbenchSnapshot,
  cardId: string,
): ModificationCard | undefined {
  for (const msg of snapshot.session.messages) {
    const matched = msg.items.find(
      (item) => item.kind === 'modification' && item.card.cardId === cardId,
    );
    if (matched?.kind === 'modification') return matched.card;
  }
  return undefined;
}

function collectAffectedFrames(card: ModificationCard, view: WorkView) {
  const timingByClip = new Map(view.timeline.clips.map((c) => [c.clipId, c]));
  const clipStarts: number[] = [];
  const transitionSeams: number[] = [];
  for (const cmd of card.commands) {
    if (cmd.type === 'add_clip') {
      const timing = timingByClip.get(cmd.clip.id);
      if (timing) clipStarts.push(timing.startFrame);
    } else if (cmd.type === 'add_transition' || cmd.type === 'update_transition') {
      const toTiming = timingByClip.get(cmd.transition.toClipId);
      if (toTiming) transitionSeams.push(toTiming.startFrame);
    } else if ('clipId' in cmd) {
      const timing = timingByClip.get(cmd.clipId);
      if (timing) clipStarts.push(timing.startFrame);
    }
  }
  return { clipStarts, transitionSeams };
}

/**
 * 计算试看修改卡时的最佳起播帧：
 * - 优先定位到被修改片段中最早的起播位置；
 * - 若卡片仅调整转场，则从转场接缝前约 1 秒起播，方便立刻看清过渡效果；
 * - 未匹配到具体片段（如整片画幅切换）时回退至片头第 0 帧。
 */
export function previewStartFrame(
  snapshot: WorkbenchSnapshot,
  view: WorkView,
  cardId: string | undefined,
): number {
  if (!cardId || (view.status === 'preview' && view.planId)) return 0;
  const card = findModificationCard(snapshot, cardId);
  if (!card) return 0;

  const { clipStarts, transitionSeams } = collectAffectedFrames(card, view);
  if (clipStarts.length > 0) return Math.max(0, Math.min(...clipStarts));
  if (transitionSeams.length > 0) {
    const leadFrames = Math.max(1, Math.round(view.work.fps.numerator / view.work.fps.denominator));
    return Math.max(0, Math.min(...transitionSeams) - leadFrames);
  }
  return 0;
}
