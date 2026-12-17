import { EditProposalSchema, VideoToolSchemas, type ModificationCard } from '@linetest/contracts';
import type { WorkbenchHostController } from '../../../workbench/workbench-controller.js';
import {
  callDirector,
  reviewVersion,
  voiceClip,
} from '../../../__tests__/fixtures/media-fixtures.js';

export const add = { type: 'add_clip', trackId: 'voice', clip: voiceClip('line', '原稿') };
export const change = { type: 'edit_take', clipId: 'line', takeId: 'a', text: '新稿' };
export const independent = { type: 'set_aspect_ratio', aspectRatio: '9:16' };
export const music = {
  plan: '初稿',
  summary: '加入底乐',
  ops: [{ op: 'set_audio', bgm: { presetId: 'coastal_breeze', loopToEnd: true } }],
};
export const dict = {
  type: 'set_pronunciation_dict',
  rules: [{ id: 'rule', term: '原稿', reading: '替换文本' }],
};
export const cutCommand = {
  type: 'set_cut',
  cut: { id: 'short', title: '开头', segments: [{ startTick: 0, endTick: 90000 }] },
};
export const lineWithWord = {
  ...add,
  clip: {
    ...add.clip,
    takes: [
      {
        id: 'a',
        label: 'A',
        payload: {
          kind: 'narration',
          text: '原稿',
          words: [{ id: 'word', text: '原稿', startTick: 12000, endTick: 36000 }],
        },
      },
    ],
  },
};
export const anchored = {
  type: 'add_clip',
  trackId: 'cue',
  clip: {
    ...voiceClip('child', '挂靠'),
    anchor: { targetClipId: 'line', cueId: 'word', offsetTicks: 0 },
  },
};
export const slider = (fieldPath: string[], value: number) => ({
  id: 'time',
  label: '时间',
  commandIndex: 0,
  kind: 'slider',
  fieldPath: ['clip', ...fieldPath],
  value,
  min: 0,
  max: 300000,
  step: 1,
});

export function wholePlanHarness(host: WorkbenchHostController) {
  const edit = async (
    command: unknown,
    options: { plan?: string | undefined; supersedesCardId?: string } = { plan: '初稿' },
  ) =>
    VideoToolSchemas.edit_timeline.output.options[0].parse(
      await callDirector(host, 'edit_timeline', {
        summary: '修订',
        commands: [command],
        ...options,
      }),
    ).card;
  const review = (
    card: ModificationCard,
    action: 'accept' | 'reject' | 'preview' | 'undo' = 'accept',
  ) =>
    host.dispatch({
      type: 'review_card',
      cardId: card.cardId,
      action,
      reviewVersion: reviewVersion(host, card.cardId),
    });
  const current = (card: ModificationCard) => {
    for (const m of host.getSnapshot().session.messages)
      for (const i of m.items)
        if (i.kind === 'modification' && i.card.cardId === card.cardId) return i.card;
    throw Error('缺少卡');
  };
  const whole = (
    cards: ModificationCard[],
    action: 'accept' | 'preview' | 'end_preview' = 'accept',
  ) => {
    const planId = cards[0]?.plan?.id;
    if (!planId) throw Error('缺少方案');
    return host.dispatch({
      type: 'review_plan',
      reviewVersion: reviewVersion(host, cards[0]?.cardId),
      action,
      planId,
      cardIds: cards.map((c) => c.cardId),
    });
  };
  const bgm = async () =>
    VideoToolSchemas.edit_timeline.output.options[0].parse(
      await callDirector(host, 'edit_timeline', music),
    ).card;
  return { edit, review, current, whole, bgm };
}

export async function proposePlanEdit(
  host: WorkbenchHostController,
  commands: unknown[],
  tunableParams: unknown[] = [],
  plan = '初稿',
) {
  // 调参控件由领域提案持有，导演工具只暴露时间轴编辑。
  if (tunableParams.length) {
    const editor = host['current']?.editor;
    if (!editor) throw Error('缺少作品编辑器');
    return editor.propose(EditProposalSchema.parse({ summary: '调整', commands, tunableParams }), {
      plan,
    });
  }
  return VideoToolSchemas.edit_timeline.output.options[0].parse(
    await callDirector(host, 'edit_timeline', {
      summary: '调整',
      plan,
      commands,
    }),
  ).card;
}

export async function dubNarration(host: WorkbenchHostController, batch = false) {
  const result = await callDirector(host, 'speak_narration', {
    synthesize: true,
    plan: '初稿',
    summary: '配音',
    clipIds: ['line'],
    ...(batch && { syncVisualTrack: false }),
  });
  if (!('card' in result) || !result.card) throw Error('缺少配音卡');
  return result.card;
}
