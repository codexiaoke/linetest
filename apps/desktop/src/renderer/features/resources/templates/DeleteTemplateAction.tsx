import { useState } from 'react';
import type { Send } from '../../../shared/model';
import { Button } from '../../../shared/ui';
import { useTemplateRequest } from './useTemplateRequest';
import s from '../components/TemplateThumbCard.module.css';

/** 确认只对当前卡片生效，是否移除由后续目录快照决定。 */
export function DeleteTemplateAction({
  kind,
  item,
  send,
}: {
  kind: 'component' | 'style_kit';
  item: { id: string; name: string };
  send: Send;
}) {
  const [confirm, setConfirm] = useState(false);
  const { busy, error, run } = useTemplateRequest(send);
  if (!confirm)
    return (
      <Button
        size="xs"
        className={s.remove}
        aria-label={'删除 ' + item.name}
        onClick={() => setConfirm(true)}
      >
        删除
      </Button>
    );
  return (
    <>
      <Button size="xs" disabled={busy} onClick={() => setConfirm(false)}>
        取消
      </Button>
      <Button
        size="xs"
        disabled={busy}
        variant="danger"
        aria-label={'确认删除 ' + item.name}
        onClick={async () => {
          if (await run({ type: 'delete_user_template', kind, id: item.id })) setConfirm(false);
        }}
      >
        {busy ? '删除中…' : '确认删除'}
      </Button>
      {error && (
        <span className={s.error} role="alert">
          {error}
        </span>
      )}
    </>
  );
}
