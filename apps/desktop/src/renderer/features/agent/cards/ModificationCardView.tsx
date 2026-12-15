import { useState } from 'react';
import { formatShortCardId } from '@linetest/contracts';
import {
  AlertCircleIcon,
  ArrowRight01Icon,
  EyeIcon,
  SparklesIcon,
} from '@hugeicons/core-free-icons';
import { userError, type Send } from '../../../shared/model';
import { Badge, Button, Icon } from '../../../shared/ui';
import { tuneCard, type Card } from '../review/card-responses';
import { cardSummary, describeCommands } from '../review/describe-command';
import type { ReviewView } from '../review/review-labels';
import {
  CARD_HINT,
  CommandDetailBody,
  EditWarnings,
  ModificationParamsFieldset,
  STATUS_LABELS,
  summarizeCommandGroups,
} from './ModificationCardParts';
import { CompactSettledCardRow, SettledModificationsGroup } from './SettledModificationsGroup';
import m from './ModificationCardView.module.css';

export { SettledModificationsGroup };

function resolveBadgeText(card: Card, preview: boolean): string {
  if (card.planError) return '暂不可接受';
  if (card.undoBlockedReason) return '暂不可撤销';
  return preview ? '正在试看' : STATUS_LABELS[card.status];
}

function isCardBlocked(card: Card): boolean {
  if (card.status === 'blocked_by_lock') return true;
  return card.status === 'pending' && Boolean(card.undoBlockedReason || card.planError);
}

function ModificationDetailsDisclosure({
  card,
  described,
}: {
  card: Card;
  described: ReturnType<typeof describeCommands>;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  if (described.length === 0 && card.stagingScenePaths.length === 0) return null;
  const groups = summarizeCommandGroups(described);
  return (
    <div className={m.detailsWrap}>
      <Button
        size="xs"
        variant="ghost"
        className={m.detailsToggle}
        aria-expanded={detailsOpen}
        onClick={() => setDetailsOpen((open) => !open)}
      >
        <span className={m.chevron} aria-hidden="true">
          <Icon icon={ArrowRight01Icon} size={12} />
        </span>
        <span>变更明细 · {described.length} 项</span>
        {groups.length > 0 && (
          <span className={m.inlineDigest}>
            {groups.map((g) => `${g.label}×${g.count}`).join(' · ')}
          </span>
        )}
      </Button>
      {detailsOpen && <CommandDetailBody described={described} card={card} />}
    </div>
  );
}

function ModificationActionBar({
  card,
  preview,
  blocked,
  pending,
  batchAccepting,
  requiredId,
  send,
}: {
  card: Card;
  preview: boolean;
  blocked: boolean;
  pending: boolean;
  batchAccepting: boolean;
  requiredId: string | undefined;
  send: Send;
}) {
  return (
    <div className={m.actions}>
      <Button
        size="sm"
        variant="subtle"
        className={preview ? m.previewActive : undefined}
        disabled={blocked || Boolean(card.previewBlockedReason)}
        title={card.previewBlockedReason}
        onClick={() =>
          void send({
            type: 'review_card',
            cardId: card.cardId,
            action: preview ? 'end_preview' : 'preview',
          })
        }
      >
        <Icon icon={EyeIcon} size={13} />
        {preview ? '退出试看' : '试看'}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className={m.rejectBtn}
        disabled={pending && batchAccepting}
        onClick={() => void send({ type: 'review_card', cardId: card.cardId, action: 'reject' })}
      >
        拒绝
      </Button>
      <Button
        size="sm"
        variant="primary"
        className={m.acceptBtn}
        disabled={(!requiredId && blocked) || batchAccepting}
        onClick={() => {
          if (!requiredId) {
            void send({
              type: 'review_card',
              cardId: card.cardId,
              action: 'accept',
              reviewVersion: card.reviewVersion,
            });
            return;
          }
          const target = document.getElementById('plan-member-' + requiredId);
          target?.focus();
          target?.scrollIntoView({ block: 'nearest' });
        }}
      >
        {requiredId ? '需先接受 ' + formatShortCardId(requiredId) : '接受'}
      </Button>
    </div>
  );
}

function resolveBadgeTone(blocked: boolean, preview: boolean): 'danger' | 'accent' | 'warning' {
  if (blocked) return 'danger';
  return preview ? 'accent' : 'warning';
}

function resolveBlockedMessage(card: Card): string {
  return userError(
    card.planError ?? card.undoBlockedReason ?? '请先解锁涉及的片段或元素，再接受修改。',
  );
}

/**
 * 修改提案卡：
 * - 待审阅 / 定稿锁拦截：以瘦身卡片呈现（短 ID、摘要与状态同行，变更明细以自然中文展示，保留试看、调参与审批）；
 * - 已接受 / 已拒绝 / 已被取代 / 已撤回：压为紧凑单行条目，默认不占聊天流版面，不显示审批按钮，点开可随时回查明细。
 */
export function ModificationCardView({
  card,
  send,
  previewId,
  view,
  batchAccepting = false,
  requiredId,
}: {
  card: Card;
  send: Send;
  previewId: string | undefined;
  view?: ReviewView;
  batchAccepting?: boolean;
  requiredId?: string | undefined;
}) {
  const pending = card.status === 'pending';
  const blocked = isCardBlocked(card);
  const preview = card.cardId === previewId;

  if (!pending && !blocked) {
    return <CompactSettledCardRow card={card} view={view} send={send} />;
  }

  const described = describeCommands(card.commands, view, card.commandContext);
  const shortId = formatShortCardId(card.cardId);

  return (
    <article className={m.card} data-status={card.status} data-preview={preview || undefined}>
      <header className={m.head}>
        <span className={m.headTitle}>
          <Icon icon={blocked ? AlertCircleIcon : SparklesIcon} size={13} />
          <strong className={m.summary}>{cardSummary(card, view)}</strong>
        </span>
        <span className={m.headMeta}>
          <code className={m.shortId} title={CARD_HINT}>
            {shortId}
          </code>
          <Badge tone={resolveBadgeTone(blocked, preview)}>{resolveBadgeText(card, preview)}</Badge>
        </span>
      </header>

      {Boolean(card.plan?.dependsOn.length) && (
        <span className={m.cmdSubDetail}>
          依赖 {card.plan?.dependsOn.map(formatShortCardId).join('、')}
        </span>
      )}
      {blocked && (
        <p className={m.blockedNote}>
          <Icon icon={AlertCircleIcon} size={13} />
          <span>{resolveBlockedMessage(card)}</span>
        </p>
      )}
      {card.undoReason && <div className={m.cmdSubDetail}>{card.undoReason}</div>}
      <EditWarnings card={card} />
      <ModificationDetailsDisclosure card={card} described={described} />
      <ModificationParamsFieldset
        card={card}
        view={view}
        disabled={false}
        onTune={(paramId, value) => void send(tuneCard(card, paramId, value))}
      />
      <ModificationActionBar
        card={card}
        preview={preview}
        blocked={blocked}
        pending={pending}
        batchAccepting={batchAccepting}
        requiredId={requiredId}
        send={send}
      />
    </article>
  );
}
