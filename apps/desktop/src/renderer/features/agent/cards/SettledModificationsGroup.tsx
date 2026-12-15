import { useState } from 'react';
import { formatShortCardId } from '@linetest/contracts';
import { ArrowRight01Icon, Cancel01Icon, Tick02Icon } from '@hugeicons/core-free-icons';
import { userError, type Send } from '../../../shared/model';
import { Button, Icon } from '../../../shared/ui';
import type { Card } from '../review/card-responses';
import {
  cardSummary,
  describeCommands,
  type CommandPresentation,
} from '../review/describe-command';
import { displayName, type ReviewView } from '../review/review-labels';
import { CARD_HINT, CommandDetailBody, EditWarnings, STATUS_LABELS } from './ModificationCardParts';
import m from './ModificationCardView.module.css';
import s from './SettledModifications.module.css';

function invalidatedHeadline(card: Card): string {
  if (card.status === 'superseded' && card.supersededByCardId) {
    return `已被 ${formatShortCardId(card.supersededByCardId)} 取代`;
  }
  const reason = displayName(card.withdrawnReason);
  if (card.status === 'withdrawn' && reason) return `已撤回：${reason}`;
  return STATUS_LABELS[card.status];
}

function InvalidatedCardRow({
  card,
  summary,
  shortId,
  described,
  open,
  onToggle,
}: {
  card: Card;
  summary: string;
  shortId: string;
  described: readonly CommandPresentation[];
  open: boolean;
  onToggle: () => void;
}) {
  const headline = invalidatedHeadline(card);
  const hasDetails = described.length > 0 || card.stagingScenePaths.length > 0;

  return (
    <article className={s.compactRow} data-status={card.status}>
      <Button
        size="xs"
        variant="ghost"
        className={s.compactToggle}
        aria-expanded={open}
        onClick={onToggle}
      >
        <span className={s.compactIcon} data-status={card.status} aria-hidden="true">
          <Icon icon={Cancel01Icon} size={12} />
        </span>
        <span className={s.compactSummary} title={`${headline} · ${summary}`}>
          {headline}
        </span>
        <code className={s.compactShortId} title={CARD_HINT}>
          {shortId}
        </code>
        <span className={s.chevron} aria-hidden="true">
          <Icon icon={ArrowRight01Icon} size={11} />
        </span>
      </Button>
      {open && (
        <div className={s.invalidatedDetail}>
          <div className={s.invalidatedSummary}>原提案：{summary}</div>
          {card.undoReason && <div className={m.cmdSubDetail}>{card.undoReason}</div>}
          {hasDetails && <CommandDetailBody described={described} card={card} />}
        </div>
      )}
    </article>
  );
}

/** 已处理卡片可回查明细。自动接受时也要让创作者看到配音提醒和撤销入口。 */
export function CompactSettledCardRow({
  card,
  view,
  send,
}: {
  card: Card;
  view?: ReviewView;
  send: Send;
}) {
  const [open, setOpen] = useState(false);
  const described = describeCommands(card.commands, view, card.commandContext);
  const shortId = formatShortCardId(card.cardId);
  const summary = cardSummary(card, view);

  if (card.status === 'superseded' || card.status === 'withdrawn') {
    return (
      <InvalidatedCardRow
        card={card}
        summary={summary}
        shortId={shortId}
        described={described}
        open={open}
        onToggle={() => setOpen((prev) => !prev)}
      />
    );
  }

  const accepted = card.status === 'accepted';
  const hideStatus = Boolean(card.undoOfCardId && card.status === 'undone');
  const hasDetails = described.length > 0 || card.stagingScenePaths.length > 0;
  const undoTooltip = card.undoBlockedReason ? userError(card.undoBlockedReason) : undefined;

  return (
    <article className={s.compactRow} data-status={card.status}>
      <Button
        size="xs"
        variant="ghost"
        className={s.compactToggle}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className={s.compactIcon} data-status={card.status} aria-hidden="true">
          <Icon icon={accepted ? Tick02Icon : Cancel01Icon} size={12} />
        </span>
        <span className={s.compactSummary} title={summary}>
          {summary}
        </span>
        <span className={s.chevron} aria-hidden="true">
          <Icon icon={ArrowRight01Icon} size={11} />
        </span>
      </Button>
      <div className={s.compactMetaBar}>
        <span className={s.compactMetaLeft}>
          {described.length > 0 && <span className={s.compactCount}>{described.length} 项</span>}
          {!hideStatus && <span className={s.compactStatus}>{STATUS_LABELS[card.status]}</span>}
          <code className={s.compactShortId} title={CARD_HINT}>
            {shortId}
          </code>
        </span>
        {accepted && !card.undoOfCardId && (
          <span className={s.undo} title={undoTooltip}>
            <Button
              size="xs"
              variant="ghost"
              disabled={Boolean(card.undoBlockedReason)}
              title={undoTooltip}
              onClick={() =>
                void send({ type: 'review_card', cardId: card.cardId, action: 'undo' })
              }
            >
              撤销这张修改
            </Button>
          </span>
        )}
      </div>
      {card.undoReason && <div className={m.cmdSubDetail}>{card.undoReason}</div>}
      {accepted && <EditWarnings card={card} />}
      {open && hasDetails && <CommandDetailBody described={described} card={card} />}
    </article>
  );
}

function settledGroupLabel(
  cards: readonly Card[],
  view: ReviewView,
  revisions: boolean,
  acceptedCount: number,
): string {
  if (revisions) return `导演改了 ${cards.length} 版，这是最新一版`;
  if (cards.length === 1 && cards[0]) {
    const only = cards[0];
    const prefix = only.status === 'accepted' ? '已应用修改' : '已拒绝修改';
    return `${prefix}：${cardSummary(only, view)}`;
  }
  const rejectedCount = cards.length - acceptedCount;
  if (rejectedCount === 0) return `已应用 ${acceptedCount} 项修改`;
  if (acceptedCount === 0) return `已拒绝 ${rejectedCount} 项修改`;
  return `已应用 ${acceptedCount} 项 · 已拒绝 ${rejectedCount} 项修改`;
}

/**
 * 同一轮回复中所有已自动生效或已审阅的修改卡，默认收成一行极简透明折叠条，
 * 避免高权限自动成片时在对话流中堆叠大量卡片；点开后按紧凑单行逐条展开核查。
 */
export function SettledModificationsGroup({
  cards,
  view,
  send,
}: {
  cards: readonly Card[];
  view?: ReviewView;
  send: Send;
}) {
  const [expanded, setExpanded] = useState(false);
  if (cards.length === 0) return null;

  const revisions = cards[0]?.status === 'superseded';
  const acceptedCount = cards.filter((c) => c.status === 'accepted').length;
  const totalCommands = cards.reduce((sum, c) => sum + c.commands.length, 0);
  const label = settledGroupLabel(cards, view, revisions, acceptedCount);

  return (
    <div className={s.settledGroup}>
      <Button
        size="xs"
        variant="ghost"
        className={s.settledToggle}
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
      >
        {!revisions && (
          <span
            className={s.compactIcon}
            data-status={acceptedCount > 0 ? 'accepted' : 'rejected'}
            aria-hidden="true"
          >
            <Icon icon={acceptedCount > 0 ? Tick02Icon : Cancel01Icon} size={12} />
          </span>
        )}
        <span className={s.settledLabel}>{label}</span>
        {!revisions && totalCommands > 0 && (
          <span className={s.compactCount}>共 {totalCommands} 处变更</span>
        )}
        <span className={s.chevron} aria-hidden="true">
          <Icon icon={ArrowRight01Icon} size={12} />
        </span>
      </Button>
      {expanded && (
        <div className={s.settledList}>
          {cards.map((card) => (
            <CompactSettledCardRow key={card.cardId} card={card} view={view} send={send} />
          ))}
        </div>
      )}
    </div>
  );
}
