import { useState } from 'react';
import { command, type ClipView, type Send } from '../../shared/model';
import { Button, TextArea } from '../../shared/ui';
import s from './ScriptTab.module.css';

/** 改词请求只针对打开编辑器时的候选，成功后收起，失败保留草稿。 */
export function NarrationEditor({
  clip,
  text,
  send,
  close,
  disabled,
}: {
  clip: ClipView;
  text: string;
  send: Send;
  close: () => void;
  disabled: boolean;
}) {
  const [draft, setDraft] = useState(text);
  const [saving, setSaving] = useState(false);
  return (
    <form
      className={s.edit}
      onSubmit={async (e) => {
        e.preventDefault();
        if (saving || disabled || !draft.trim()) return;
        setSaving(true);
        try {
          if (
            await send(
              command({
                type: 'edit_take',
                clipId: clip.id,
                takeId: clip.activeTakeId,
                text: draft,
              }),
            )
          )
            close();
        } finally {
          setSaving(false);
        }
      }}
    >
      <TextArea
        aria-label="旁白文本"
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
      <div className={s.actions}>
        <Button
          size="xs"
          type="submit"
          variant="primary"
          disabled={disabled || saving || !draft.trim() || draft.trim() === text}
        >
          保存
        </Button>
        <Button size="xs" disabled={saving} onClick={close}>
          取消
        </Button>
      </div>
    </form>
  );
}
