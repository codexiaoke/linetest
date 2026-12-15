import type { WorkbenchSnapshot } from '@linetest/contracts';
import type { Send, WorkView } from '../../../shared/model';
import { Button } from '../../../shared/ui';
import s from '../TopToolbar.module.css';

function findPreviewCard(snapshot: WorkbenchSnapshot, view: WorkView) {
  if (view.status !== 'preview' || !view.cardId) return undefined;
  const item = snapshot.session.messages
    .flatMap((m) => m.items)
    .find((i) => i.kind === 'modification' && i.card.cardId === view.cardId);
  return item?.kind === 'modification' ? item.card : undefined;
}

/** 试看状态横幅：方案或成员试看仅提供退出按钮，散卡试看保留接受/拒绝快捷操作。 */
export function PreviewBanner({
  snapshot,
  view,
  send,
}: {
  snapshot: WorkbenchSnapshot;
  view: WorkView;
  send: Send;
}) {
  if (view.status !== 'preview') return null;
  const card = findPreviewCard(snapshot, view);
  const isPlanPreview = Boolean(view.planId || card?.plan);

  return (
    <div className={s.previewBanner}>
      <strong>{view.planId ? '正在试看整片方案' : '正在试看修改卡'}</strong>
      {isPlanPreview ? (
        <Button
          size="xs"
          onClick={() => {
            if (view.planId) {
              void send({ type: 'review_plan', planId: view.planId, action: 'end_preview' });
            } else if (view.cardId) {
              void send({ type: 'review_card', cardId: view.cardId, action: 'end_preview' });
            }
          }}
        >
          看原片
        </Button>
      ) : (
        (
          [
            ['end_preview', '退出试看'],
            ['accept', '接受修改'],
            ['reject', '拒绝修改'],
          ] as const
        ).map(([action, label]) => (
          <Button
            size="xs"
            key={action}
            onClick={() =>
              view.cardId &&
              void send({
                type: 'review_card',
                action,
                cardId: view.cardId,
                ...(action === 'accept' && { reviewVersion: card?.reviewVersion }),
              })
            }
          >
            {label}
          </Button>
        ))
      )}
    </div>
  );
}
