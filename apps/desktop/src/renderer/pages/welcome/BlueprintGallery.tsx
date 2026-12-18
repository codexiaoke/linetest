import { useState } from 'react';
import { findBuiltinStyleKit, type WorkbenchSnapshot } from '@linetest/contracts';
import { userError, type Send } from '../../shared/model';
import { Button, SegmentedControl } from '../../shared/ui';
import s from './BlueprintGallery.module.css';

type Catalog = WorkbenchSnapshot['templates'];
export type Blueprint = Catalog['blueprints'][number];
const genres = [
  { value: 'all', label: '全部' },
  { value: 'general', label: '通用' },
  { value: 'kinetic', label: '动感视觉' },
  { value: 'talking_head', label: '口播' },
  { value: 'product_demo', label: '产品演示' },
  { value: 'explainer', label: '原理讲解' },
  { value: 'vlog', label: '旅行 Vlog' },
  { value: 'news', label: '资讯观点' },
] as const;

interface Props {
  templates: Catalog;
  send: Send;
  templateNotice?: string | undefined;
  selected: Blueprint | undefined;
  creating: boolean;
  onSelect: (item: Blueprint) => void;
  onStart: (item: Blueprint) => void;
}

/** 这里只列出用户保存或导入的模板。内置配方仍由宿主为历史作品和导演解析。 */
export function BlueprintGallery({
  templates,
  send,
  templateNotice,
  selected,
  creating,
  onSelect,
  onStart,
}: Props) {
  const [genre, setGenre] = useState<(typeof genres)[number]['value']>('all');
  const [confirmId, setConfirmId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function manage(id?: string) {
    if (busy) return;
    if (!id) setConfirmId(undefined);
    setBusy(true);
    setError('');
    try {
      const ok = await send(
        id
          ? { type: 'delete_user_template', kind: 'blueprint', id }
          : { type: 'import_template_pack' },
      );
      if (ok) {
        setConfirmId(undefined);
        if (!id) setGenre('all');
      }
    } catch (err) {
      setError(userError(err));
    } finally {
      setBusy(false);
    }
  }
  const personal = templates.blueprints.filter((item) => item.source === 'user');
  const options = genres.filter(
    ({ value }) => value === 'all' || personal.some((item) => item.genre === value),
  );
  // 删掉某类最后一个模板后不保留失效的筛选条件。
  const filter = options.some(({ value }) => value === genre) ? genre : 'all';
  const visible = personal.filter((item) => filter === 'all' || item.genre === filter);
  return (
    <div className={s.gallery}>
      <div className={s.tools}>
        {options.length > 2 && (
          <SegmentedControl
            label="模板题材"
            options={options}
            disabled={busy}
            value={filter}
            onChange={(next) => {
              setGenre(next);
              setConfirmId(undefined);
            }}
          />
        )}
        {personal.length === 0 && (
          <small>还没有旧版配方。你可以导入模板包，或在工作台选择「存为旧版配方」。</small>
        )}
        <Button variant="subtle" disabled={creating || busy} onClick={() => manage()}>
          {busy && !confirmId ? '正在导入…' : '导入模板包'}
        </Button>
      </div>
      {templateNotice && (
        <div className={s.notice} role="status">
          {templateNotice}
        </div>
      )}
      {error && (
        <div role="alert" className={s.error}>
          {error}
        </div>
      )}
      <div className={s.grid}>
        {visible.map((item) => {
          const kit =
            templates.styleKits.find((k) => k.id === item.defaultStyleKitId) ??
            findBuiltinStyleKit(item.defaultStyleKitId);
          return (
            <article key={item.id} className={s.card} data-selected={item.id === selected?.id}>
              {item.thumbnailDataUrl && (
                <img className={s.preview} src={item.thumbnailDataUrl} alt="" loading="lazy" />
              )}
              <div className={s.body}>
                <h3>{item.name}</h3>
                <p>{item.tagline}</p>
                <small>
                  {item.defaultAspectRatio}
                  {kit && ' · ' + kit.name}
                </small>
              </div>
              <footer>
                {confirmId === item.id ? (
                  <>
                    <Button disabled={busy} onClick={() => setConfirmId(undefined)}>
                      取消
                    </Button>
                    <Button
                      variant="danger"
                      disabled={busy || creating}
                      aria-label={'确认删除 ' + item.name}
                      onClick={() => manage(item.id)}
                    >
                      {busy ? '删除中…' : '确认删除'}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      size="xs"
                      className={s.remove}
                      disabled={creating || busy}
                      aria-label={'删除 ' + item.name}
                      onClick={() => setConfirmId(item.id)}
                    >
                      删除
                    </Button>
                    <Button
                      className={s.fill}
                      aria-label={'套用模板 ' + item.name}
                      aria-pressed={item.id === selected?.id}
                      disabled={creating || busy}
                      onClick={() => onSelect(item)}
                    >
                      套用模板
                    </Button>
                    <Button
                      className={s.start}
                      variant="subtle"
                      aria-label={'用模板新建 ' + item.name}
                      disabled={creating || busy}
                      onClick={() => onStart(item)}
                    >
                      用模板新建
                    </Button>
                  </>
                )}
              </footer>
            </article>
          );
        })}
      </div>
    </div>
  );
}
