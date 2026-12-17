import { formatShortCardId, VideoToolSchemas } from '@linetest/contracts';
import type { WorkbenchHostController } from '../../../workbench/workbench-controller.js';
import {
  callDirector,
  reviewVersion,
  voiceClip,
} from '../../../__tests__/fixtures/media-fixtures.js';

export function cardUndoHarness(host: WorkbenchHostController) {
  const edit = async (...commands: unknown[]) =>
    VideoToolSchemas.edit_timeline.output.options[0].parse(
      await callDirector(host, 'edit_timeline', { summary: '修订台词', commands }),
    );
  const review = (cardId: string, action: 'undo' | 'accept' | 'reject' | 'preview' = 'accept') =>
    host.dispatch({
      type: 'review_card',
      cardId,
      action,
      reviewVersion: reviewVersion(host, cardId),
    });
  const accept = async (...commands: unknown[]) => {
    const { card } = await edit(...commands);
    await review(card.cardId);
    return card.cardId;
  };
  const request = async (id: string) =>
    VideoToolSchemas.edit_timeline.output.options[1].parse(
      await callDirector(host, 'edit_timeline', {
        withdrawCardId: formatShortCardId(id),
        reason: '恢复上一版',
      }),
    );
  const card = (id: string) => {
    for (const m of host.getSnapshot().session.messages)
      for (const item of m.items)
        if (item.kind === 'modification' && item.card.cardId === id) return item.card;
    throw Error('未找到修改卡');
  };
  return { edit, review, accept, request, card };
}

export const add = { type: 'add_clip', trackId: 'voice', clip: voiceClip('line', '甲乙') };
export const editText = { type: 'edit_take', clipId: 'line', takeId: 'a', text: '甲丙' };
export const remove = { type: 'remove_track', trackId: 'overlay' };
export const lock = { type: 'lock_clip', clipId: 'line' } as const;
export const words = [
  { id: 'w1', text: '甲', startTick: 0, endTick: 100 },
  { id: 'w2', text: '乙', startTick: 110, endTick: 210 },
];
export const anchor = { targetClipId: 'line', cueId: 'w2', offsetTicks: 0 };
export const asset = {
  id: 'record',
  kind: 'audio',
  sha256: '1'.repeat(64),
  location: { kind: 'archived', path: 'assets/captures/voice.wav' },
  licenseStatus: 'owned',
} as const;
export const addWords = {
  ...add,
  clip: {
    ...add.clip,
    takes: [{ id: 'a', label: '原稿', payload: { kind: 'narration', text: '甲乙', words } }],
  },
};
