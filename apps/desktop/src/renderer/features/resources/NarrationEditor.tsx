import { useState } from 'react';
import { command, type ClipView, type Send } from '../../shared/model';
import { Button, FieldLabel, TextArea } from '../../shared/ui';
import s from './ScriptTab.module.css';

/** 主文和副文在当前候选一次保存，由宿主处理词锚和录音。 */
export function NarrationEditor({
  clip,
  payload,
  send,
  close,
  disabled,
}: {
  clip: ClipView;
  payload: Extract<ClipView['takes'][number]['payload'], { kind: 'narration' }>;
  send: Send;
  close: () => void;
  disabled: boolean;
}) {
  const [draft, setDraft] = useState(payload.text);
  const [secondaryDraft, setSecondaryDraft] = useState(payload.secondaryText ?? '');
  const [saving, setSaving] = useState(false);
  const text = draft.trim();
  const secondaryText = secondaryDraft.trim();
  const changedText = text !== payload.text.trim();
  const changedSecondary = secondaryText !== (payload.secondaryText ?? '').trim();
  const canSave = !disabled && !saving && Boolean(text) && (changedText || changedSecondary);

  async function save() {
    if (!canSave) return;
    const request = command({
      type: 'edit_take',
      clipId: clip.id,
      takeId: clip.activeTakeId,
      text,
      ...(changedSecondary && { secondaryText }),
    });
    setSaving(true);
    try {
      if (await send(request)) close();
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      aria-label="编辑字幕"
      className={s.edit}
      onSubmit={async (e) => {
        e.preventDefault();
        await save();
      }}
    >
      <FieldLabel>
        主字幕
        <TextArea
          aria-label="旁白文本"
          autoFocus
          disabled={disabled || saving}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <small>用 **关键词** 标记影院字幕高亮</small>
      </FieldLabel>
      <FieldLabel>
        双语副文
        <TextArea
          value={secondaryDraft}
          disabled={disabled || saving}
          onChange={(e) => setSecondaryDraft(e.target.value)}
        />
      </FieldLabel>
      <div className={s.actions}>
        <Button size="xs" type="submit" variant="primary" disabled={!canSave}>
          保存
        </Button>
        <Button size="xs" disabled={saving} onClick={close}>
          取消
        </Button>
      </div>
    </form>
  );
}
