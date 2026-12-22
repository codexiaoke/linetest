import { randomUUID } from 'node:crypto';
import {
  ModificationCardSchema,
  formatShortCardId,
  type ModificationCard,
} from '@linetest/contracts';
import { recordChange } from '../cards/card-plans.js';
import { cardAudioIds } from '../storage/work-index-db.js';
import { reviseSingleCard } from './card-commit.js';
import { buildProposalBase, projectPlanDraft, projectSingleCard } from './card-projection.js';
import { prepareAudio } from './pending-audio.js';
import {
  assertCardReviewable,
  projectSessionUndo,
  recheckCardProposal,
  resolveOpenCardEntry,
} from './review-guard.js';
import { proposalOf, type EditorRuntime } from './work-editor-types.js';

/** 主动撤回未审卡并回收暂存。已接受卡另建待审撤销卡，自动接受档也须人工确认。 */
export function executeWithdraw(
  host: EditorRuntime,
  cardRef: string,
  reason: string,
): ModificationCard {
  if (host.repo.requiresReopen) throw new Error('请重新打开作品以恢复磁盘状态');
  const trimmedReason = reason.trim();
  if (!trimmedReason) throw new Error('撤回原因不能为空');
  const { card } = resolveOpenCardEntry(host.repo, host.log, cardRef, 'withdraw');
  if (card.status === 'accepted') {
    projectSessionUndo(host, card.cardId);
    const undo = ModificationCardSchema.parse({
      cardId: randomUUID(),
      undoOfCardId: card.cardId,
      undoReason: trimmedReason,
      status: 'pending',
      summary: `撤销 ${formatShortCardId(card.cardId)}：${card.summary}`,
      commands: [],
    });
    host.log.add('agent', { kind: 'modification', card: undo }, (entry, conversationId, reorder) =>
      host.repo.saveProposal(undo, entry, conversationId, { reorder }),
    );
    return undo;
  }
  const withdrawn = ModificationCardSchema.parse({
    ...card,
    status: 'withdrawn',
    withdrawnReason: trimmedReason,
  });
  reviseSingleCard(host, withdrawn);
  return withdrawn;
}

export function executeTune(
  host: EditorRuntime,
  id: string,
  param: string,
  value: string | number | boolean,
) {
  const { card } = host.log.card(id);
  assertCardReviewable(card);
  const base = buildProposalBase(host, { supersedesCardId: id });
  const conditions = host.repo.index.cardConditions(id) ?? {};
  // 调参仍以原卡为准，保留其草稿标识。仅在校验时投影本卡已经持有的原声。
  const projected = conditions.videoVoices
    ? prepareAudio(host.repo, base.work, proposalOf(card), { conditions }).work
    : base.work;
  const tuned = host.domain.tune(projected, card, param, value);
  // 文件归属是宿主审批的边界，调参不得转移候选文件所有权。
  if (JSON.stringify(tuned.stagingScenePaths) !== JSON.stringify(card.stagingScenePaths))
    throw new Error('调参不能更换暂存候选');
  const owned = new Set(conditions.videoVoices?.map(({ voice }) => voice.id));
  if (
    [...cardAudioIds(tuned)].some(
      (aid) => !owned.has(aid) && !host.repo.work.assets.some((asset) => asset.id === aid),
    )
  )
    throw new Error('调参不能引用暂存音频');
  const audio = prepareAudio(host.repo, base.work, proposalOf(tuned), { conditions });
  const { status, commandContext, summary } = recheckCardProposal(
    host.repo.directory,
    host.domain,
    card,
    audio,
  );
  const checked = { ...tuned, status, commandContext, summary };
  if (!card.plan) {
    const preview =
      host.preview?.target.cardId === id && status === 'pending'
        ? projectSingleCard(host, base.work, checked)
        : undefined;
    return reviseSingleCard(host, checked, { projected: preview });
  }
  const next = projectPlanDraft(host, base.work, checked).work;
  reviseSingleCard(
    host,
    recordChange({
      changes: base.changes,
      card: checked,
      before: base.work,
      after: next,
      retained: base.plan?.dependsOn,
      readsDictionary: conditions.narration?.generation?.usesWorkDictionary,
    }),
    { prefix: base, projected: next },
  );
}
