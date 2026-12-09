import { useEffect, useRef, useState } from 'react';
import type { Send } from '../../shared/model';
import { Button } from '../../shared/ui';
import type { Card } from './card-responses';
import s from './AgentPanel.module.css';

/** 逐张等待宿主确认。前一张失败时，后续卡片留待用户逐卡检查。 */
export async function acceptPendingCards(cards: readonly Card[], send: Send, signal: AbortSignal) {
  for (const card of cards) {
    if (signal.aborted) return;
    try {
      if (await send({ type: 'review_card', cardId: card.cardId, action: 'accept' })) continue;
    } catch {
      // 与宿主返回 false 同样处理，保留原有全局错误提示。
    }
    return card;
  }
}

export function ModificationReviewBar({ cards, send }: { cards: readonly Card[]; send: Send }) {
  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState<string>();
  const inFlight = useRef<AbortController>(undefined);

  // 切换作品或会话时，已发出的单卡审阅由宿主完成，剩余卡片不再提交。
  useEffect(() => () => inFlight.current?.abort(), []);

  async function acceptAll() {
    if (inFlight.current || cards.length < 2) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setAccepting(true);
    setError(undefined);
    try {
      const failed = await acceptPendingCards(cards, send, controller.signal);
      if (failed && !controller.signal.aborted) {
        setError(`「${failed.summary}」未能接受，已停止批量审阅。`);
      }
    } finally {
      inFlight.current = undefined;
      setAccepting(false);
    }
  }

  return (
    <>
      {(cards.length >= 2 || accepting) && (
        <div className={s.reviewBar}>
          <span role="status">
            {accepting ? '正在逐张接受…' : `有 ${cards.length} 张待审修改卡`}
          </span>
          <Button variant="primary" size="xs" disabled={accepting} onClick={() => void acceptAll()}>
            全部接受 ({cards.length})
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
