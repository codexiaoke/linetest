import { useState } from 'react';
import { ComponentTemplateMetaSchema, type TemplateCatalogSnapshot } from '@linetest/contracts';
import type { Send } from '../../../shared/model';
import { Button, Checkbox, Dialog, FieldLabel, TextArea, TextField } from '../../../shared/ui';
import { useTemplateRequest } from './useTemplateRequest';
import s from './TemplatePackToolbar.module.css';

const groups = [
  { key: 'components', label: '我的画件', limit: 64 },
  { key: 'styleKits', label: '我的风格', limit: 32 },
  { key: 'blueprints', label: '我的配方', limit: 32 },
] as const;

/** 不同层级允许同名标识，按组记录取消勾选项，并始终从当前个人目录取导出范围。 */
export function ExportPackDialog({
  templates,
  send,
  close,
}: {
  templates: TemplateCatalogSnapshot;
  send: Send;
  close: () => void;
}) {
  const [excluded, setExcluded] = useState<string[]>([]);
  const [validation, setValidation] = useState('');
  const { busy, error, run } = useTemplateRequest(send);
  const sections = groups.map(({ key, label, limit }) => {
    const items = templates[key].filter((item) => item.source === 'user');
    const ids = items.map((item) => item.id).filter((id) => !excluded.includes(key + ':' + id));
    return { key, label, limit, items, ids };
  });
  const count = sections.reduce((sum, group) => sum + group.ids.length, 0);
  const over = sections.find(({ ids, limit }) => ids.length > limit);
  const hint = over
    ? over.label + '最多选择 ' + over.limit + ' 项'
    : !count
      ? '请至少选择一项个人模板'
      : '';
  const selected = (key: (typeof groups)[number]['key']) =>
    sections.find((group) => group.key === key)?.ids ?? [];
  return (
    <Dialog
      title="导出模板包"
      size="medium"
      close={() => {
        if (!busy) close();
      }}
    >
      <form
        className={s.form}
        aria-label="导出模板包"
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy || hint) return;
          const fields = new FormData(event.currentTarget);
          const text = (key: string) => String(fields.get(key) ?? '').trim();
          const name = text('name'),
            version = text('version');
          if (!name) return setValidation('请填写模板包名称。');
          if (!ComponentTemplateMetaSchema.shape.version.safeParse(version).success)
            return setValidation('请填写有效版本号，例如 1.0.0。');
          setValidation('');
          const saved = await run({
            type: 'export_template_pack',
            name,
            version,
            author: text('author') || undefined,
            description: text('description') || undefined,
            componentIds: selected('components'),
            styleKitIds: selected('styleKits'),
            blueprintIds: selected('blueprints'),
          });
          if (saved) close();
        }}
      >
        <fieldset className={s.form} disabled={busy}>
          <FieldLabel>
            模板包名称
            <TextField name="name" required maxLength={60} />
          </FieldLabel>
          <div className={s.pair}>
            <FieldLabel>
              作者（可选）
              <TextField name="author" maxLength={60} />
            </FieldLabel>
            <FieldLabel>
              版本
              <TextField name="version" required defaultValue="1.0.0" />
            </FieldLabel>
          </div>
          <FieldLabel>
            说明（可选）
            <TextArea name="description" rows={2} maxLength={240} />
          </FieldLabel>
          <div className={s.list}>
            {sections.map(({ key, label, items }) => (
              <fieldset key={key}>
                <legend>{label}</legend>
                {!items.length && <small>暂无</small>}
                {items.map((item) => {
                  const id = key + ':' + item.id;
                  return (
                    <Checkbox
                      key={id}
                      name={key}
                      value={item.id}
                      label={item.name}
                      defaultChecked={!excluded.includes(id)}
                      onChange={(checked) =>
                        setExcluded((prev) =>
                          checked ? prev.filter((v) => v !== id) : [...prev, id],
                        )
                      }
                    />
                  );
                })}
              </fieldset>
            ))}
          </div>
        </fieldset>
        {(hint || validation || error) && (
          <span className={s.error} role="alert">
            {hint || validation || error}
          </span>
        )}
        <div className={s.row}>
          <small>已选 {count} 项</small>
          <Button disabled={busy} onClick={close}>
            取消
          </Button>
          <Button variant="primary" type="submit" disabled={busy || !!hint}>
            {busy ? '正在导出…' : '导出模板包'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
