import { useState, type ReactNode } from 'react';
import type { TemplateGenre } from '@linetest/contracts';
import { userError } from '../../../shared/model';
import { Button, Dialog, FieldLabel, TextArea, TextField } from '../../../shared/ui';
import s from './SaveTemplateDialog.module.css';

export const genres = [
  { value: 'general', label: '通用' },
  { value: 'kinetic', label: '动感视觉' },
  { value: 'talking_head', label: '口播' },
  { value: 'product_demo', label: '产品演示' },
  { value: 'explainer', label: '原理讲解' },
  { value: 'vlog', label: '旅行日记' },
  { value: 'news', label: '资讯观点' },
] as const satisfies readonly { value: TemplateGenre; label: string }[];

interface Details {
  name: string;
  tagline: string;
  description: string;
}

/** 两种模板共用同一组必填字段。宿主返回失败时保留草稿，具体原因由弹窗错误条展示。 */
export function SaveTemplateDialog({
  blueprint = false,
  defaults,
  children,
  save,
  close,
  disabled,
}: {
  blueprint?: boolean;
  defaults: Details;
  children: ReactNode;
  save: (details: Details, fields: FormData) => Promise<boolean>;
  close: () => void;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const title = blueprint ? '存为我的成片模板' : '存为我的画件模板';
  return (
    <Dialog
      title={title}
      close={() => {
        if (!busy) close();
      }}
      size="medium"
    >
      <form
        aria-label={title}
        className={s.form}
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy || disabled) return;
          const fields = new FormData(event.currentTarget);
          const text = (key: string) => String(fields.get(key) ?? '').trim();
          const name = text('name'),
            tagline = text('tagline'),
            description = text('description');
          if (!name || !tagline || !description) {
            setError(
              blueprint ? '请填写配方名称、定位和说明。' : '请填写画件名称、副标题和详细说明。',
            );
            return;
          }
          setError('');
          setBusy(true);
          try {
            if (await save({ name, tagline, description }, fields)) close();
          } catch (err) {
            setError(userError(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={busy} className={s.form}>
          <FieldLabel>
            {blueprint ? '配方名称' : '画件名称'}
            <TextField
              name="name"
              required
              maxLength={40}
              defaultValue={defaults.name.slice(0, 40)}
            />
          </FieldLabel>
          <FieldLabel>
            {blueprint ? '一句话定位' : '一句话副标题'}
            <TextField name="tagline" required maxLength={80} defaultValue={defaults.tagline} />
          </FieldLabel>
          <FieldLabel>
            {blueprint ? '配方说明' : '详细说明'}
            <TextArea
              rows={2}
              name="description"
              required
              maxLength={240}
              defaultValue={defaults.description}
            />
          </FieldLabel>
          {children}
        </fieldset>
        {error && (
          <span role="alert" className={s.error}>
            {error}
          </span>
        )}
        <div className={s.actions}>
          <Button disabled={busy} onClick={close}>
            取消
          </Button>
          <Button variant="primary" type="submit" disabled={busy || disabled}>
            {busy ? '正在保存…' : '保存模板'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
