import { useEffect, useRef, useState } from 'react';
import type { Send } from '../../../shared/model';
import { Button } from '../../../shared/ui';
import type { Card } from '../review/card-responses';
import s from './ModificationReviewBar.module.css';

type ReadCardStatus = (cardId: string) => Promise<Card['status'] | undefined>;

/** 逐张读取宿主状态并等待确认。已接受的卡可跳过，遇到受锁或失败则停止。 */
export async function acceptPendingCards(
  cards: readonly Card[],
  send: Send,
  signal: AbortSignal,
  readCardStatus: ReadCardStatus,
) {
  const acceptedBefore: string[] = [];
  for (const card of cards) {
    if (signal.aborted) return;
    try {
      const status = await readCardStatus(card.cardId);
      if (signal.aborted) return;
      if (status === 'accepted') continue;
      if (status !== 'pending') return card;
      const accepted = await send({
        type: 'review_card',
        cardId: card.cardId,
        action: 'accept',
        reviewVersion: card.reviewVersion,
        ...(acceptedBefore.length && { acceptedBefore: [...acceptedBefore] }),
      }).catch(() => false);
      if (accepted) {
        acceptedBefore.push(card.cardId);
        continue;
      }
      if (signal.aborted) return;
      // 查询与接受之间宿主状态仍可能变化，用最新状态确认该卡是否已被采用。
      if ((await readCardStatus(card.cardId)) === 'accepted') continue;
    } catch {
      // 无法读取宿主状态时也停止，避免继续提交依赖前一张的卡。
    }
    return card;
  }
}

export function ModificationReviewBar({
  cards: pending,
  send,
  accepting,
  setAccepting,
  readCardStatus,
}: {
  cards: readonly Card[];
  send: Send;
  accepting: boolean;
  setAccepting: (accepting: boolean) => void;
  readCardStatus: ReadCardStatus;
}) {
  // 批量入口只接受散卡。方案须按快照上的整组卡号一次提交给宿主预检。
  const cards = pending.filter((card) => !card.plan);
  const hasPlans = cards.length !== pending.length;
  const [error, setError] = useState<string>();
  const inFlight = useRef<AbortController>(undefined);

  // 切换作品或会话时，已发出的单卡审阅由宿主完成，剩余卡片不再提交。
  useEffect(
    () => () => {
      if (inFlight.current) {
        inFlight.current.abort();
        setAccepting(false);
      }
    },
    [setAccepting],
  );

  async function acceptAll() {
    if (inFlight.current || cards.length === 0) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setAccepting(true);
    setError(undefined);
    try {
      const failed = await acceptPendingCards(cards, send, controller.signal, readCardStatus);
      if (failed && !controller.signal.aborted) {
        setError(
          cards.length === 1
            ? '未能接受这张修改。'
            : `第 ${cards.indexOf(failed) + 1} 张修改卡未能接受，已停止批量审阅。`,
        );
      }
    } finally {
      inFlight.current = undefined;
      if (!controller.signal.aborted) setAccepting(false);
    }
  }

  const progress = cards.length === 1 ? '正在接受…' : '正在逐张接受…';
  return (
    <>
      {cards.length > 0 && (
        <div className={s.reviewBar}>
          <span role="status">
            {accepting ? progress : `有 ${cards.length} 张待审${hasPlans ? '独立' : ''}修改卡`}
          </span>
          <Button variant="primary" size="xs" disabled={accepting} onClick={() => void acceptAll()}>
            {cards.length === 1
              ? '接受这张修改'
              : hasPlans
                ? `接受独立修改（${cards.length}）`
                : `全部接受（${cards.length}）`}
          </Button>
        </div>
      )}
      {error && (
        <div className={s.errorBanner} role="alert">
          {error}
        </div>
      )}
    </>
  );
}
