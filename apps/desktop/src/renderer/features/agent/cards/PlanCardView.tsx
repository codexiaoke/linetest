import { useContext, useState, type ReactNode } from 'react';
import { formatShortCardId } from '@linetest/contracts';
import { ArrowRight01Icon, EyeIcon } from '@hugeicons/core-free-icons';
import { userError, type Send } from '../../../shared/model';
import { Button, ErrorContext, Icon } from '../../../shared/ui';
import type { Card } from '../review/card-responses';
import { cardSummary } from '../review/describe-command';
import type { ReviewView } from '../review/review-labels';
import { ModificationCardView } from './ModificationCardView';
import s from './PlanCardView.module.css';

function historyLabel(title: string, cards: readonly Card[]) {
  const total = cards.filter((c) => c.status !== 'superseded').length;
  const accepted = cards.filter((c) => c.status === 'accepted').length;
  if (accepted === total) return '已接受整片方案「' + title + '」，' + total + ' 张';
  if (!accepted) return '整片方案「' + title + '」已失效，' + total + ' 张';
  return '整片方案「' + title + '」已结束，接受 ' + accepted + ' / ' + total + ' 张';
}

function PlanMemberDetails({
  cards,
  send,
  view,
  busy,
}: {
  cards: readonly Card[];
  send: Send;
  view: ReviewView;
  busy: boolean;
}) {
  const previewId = view?.status === 'preview' ? view.cardId : undefined;
  return (
    <div className={s.details}>
      {cards.map((card) => (
        <div key={card.cardId} id={'plan-member-' + card.cardId} tabIndex={-1} className={s.member}>
          <ModificationCardView
            card={card}
            send={send}
            view={view}
            previewId={previewId}
            batchAccepting={busy}
            requiredId={card.plan?.dependsOn.find(
              (id) => cards.find((c) => c.cardId === id)?.status !== 'accepted',
            )}
          />
        </div>
      ))}
    </div>
  );
}

function PlanPendingItems({ pending, view }: { pending: readonly Card[]; view: ReviewView }) {
  return (
    <ol>
      {pending.map((card) => (
        <li key={card.cardId}>
          {cardSummary(card, view)}
          {(card.status === 'blocked_by_lock' || card.planError) && (
            <div className={s.error}>
              {formatShortCardId(card.cardId)}{' '}
              {card.planError ? userError(card.planError) : '涉及已定稿的片段或元素'}
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}

function PlanPendingArticle({
  title,
  planId,
  pending,
  view,
  busy,
  accepting,
  failed,
  open,
  feedbackMessage,
  onToggleOpen,
  onTogglePreview,
  onAccept,
  details,
}: {
  title: string;
  planId: string;
  pending: readonly Card[];
  view: ReviewView;
  busy: boolean;
  accepting: boolean;
  failed: boolean;
  open: boolean;
  feedbackMessage: string | undefined;
  onToggleOpen: () => void;
  onTogglePreview: (preview: boolean) => void;
  onAccept: () => void;
  details: ReactNode;
}) {
  const preview = view?.status === 'preview' && view.planId === planId;
  const blocked = pending.some((c) => c.status === 'blocked_by_lock' || c.planError);

  return (
    <article
      className={s.plan}
      data-preview={preview || undefined}
      aria-label={'整片方案「' + title + '」'}
    >
      <div className={s.main}>
        <header>
          <strong>{title}</strong>
          <span>整片方案 · {pending.length} 张</span>
        </header>
        <PlanPendingItems pending={pending} view={view} />
        <div className={s.actions}>
          <Button
            size="sm"
            variant="subtle"
            disabled={busy || (!preview && blocked)}
            onClick={() => onTogglePreview(preview)}
          >
            <Icon icon={EyeIcon} size={14} />
            {preview ? '看原片' : '试看方案'}
          </Button>
          <Button size="sm" variant="primary" disabled={busy || blocked} onClick={onAccept}>
            {accepting ? '正在接受整片方案…' : '接受整片方案（' + pending.length + ' 张）'}
          </Button>
        </div>
        {failed && (
          <div role="alert" className={s.error}>
            {feedbackMessage || '未能接受整片方案，请检查待审卡。'}
          </div>
        )}
        <Button size="xs" variant="ghost" aria-expanded={open} onClick={onToggleOpen}>
          <Icon icon={ArrowRight01Icon} size={12} />
          {open ? '收起详情' : '展开细看'}
        </Button>
      </div>
      {details}
    </article>
  );
}

/** 只保留折叠与请求反馈状态，成员、锁、依赖和接受结果均来自工作台快照。 */
export function PlanCardView({
  cards,
  send,
  view,
  batchAccepting,
}: {
  cards: readonly Card[];
  send: Send;
  view: ReviewView;
  batchAccepting: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [failed, setFailed] = useState(false);
  const feedback = useContext(ErrorContext);
  const plan = cards[0]?.plan;
  if (!plan) return null;

  const pending = cards.filter((c) => c.status === 'pending' || c.status === 'blocked_by_lock');
  const busy = accepting || batchAccepting;
  const details = open ? (
    <PlanMemberDetails cards={cards} send={send} view={view} busy={busy} />
  ) : null;

  if (!pending.length) {
    return (
      <div className={s.history}>
        <Button size="xs" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon icon={ArrowRight01Icon} size={12} />
          <span>{historyLabel(plan.title, cards)}</span>
        </Button>
        {details}
      </div>
    );
  }

  const blocked = pending.some((c) => c.status === 'blocked_by_lock' || c.planError);
  const request = {
    type: 'review_plan' as const,
    planId: plan.id,
    cardIds: pending.map((c) => c.cardId),
  };

  async function accept() {
    if (busy || blocked) return;
    setAccepting(true);
    setFailed(false);
    try {
      const ok = await send({
        ...request,
        action: 'accept',
        reviewVersion: pending[0]?.reviewVersion,
      });
      setFailed(!ok);
    } catch {
      setFailed(true);
    } finally {
      setAccepting(false);
    }
  }

  return (
    <PlanPendingArticle
      title={plan.title}
      planId={plan.id}
      pending={pending}
      view={view}
      busy={busy}
      accepting={accepting}
      failed={failed}
      open={open}
      feedbackMessage={feedback?.message}
      onToggleOpen={() => setOpen(!open)}
      onTogglePreview={(preview) =>
        void send({ ...request, action: preview ? 'end_preview' : 'preview' })
      }
      onAccept={() => void accept()}
      details={details}
    />
  );
}
