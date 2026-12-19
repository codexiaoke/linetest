import { useRef, useState } from 'react';
import type { LibraryGuide } from '@linetest/contracts';
import type { Send } from '../../model/workbench-view';
import { Button } from '../controls/Button';
import { GuideMedia } from './GuideMedia';
import { useGuideFilter } from './GuideFilter';
import { GuideStart } from './GuideGallery';
import { GuideFields } from './GuideFields';
import { guideBody, guideFromDraft, startDraft, type GuideDraft } from './guide-draft';
import s from './GuideEditor.module.css';

type Props = {
  origin: 'creation' | 'center' | 'work';
  initial: LibraryGuide | undefined;
  guides: readonly LibraryGuide[];
  editing: boolean;
  send: Send;
  back: () => void;
  cancel: () => void;
  choose: (guide: LibraryGuide) => Promise<boolean>;
};

/** 返回选择页时保留各底稿的未保存修改。草稿只属于本次弹窗，不写入模板库。 */
export function GuideEditor(props: Props) {
  const filter = useGuideFilter();
  const [selecting, select] = useState(!props.initial);
  const [item, setItem] = useState(props.initial);
  const drafts = useRef(new Map<string, GuideDraft>());
  const [draft, setDraft] = useState(() => startDraft(props.initial, props.editing));
  function swap() {
    drafts.current.set(item?.id ?? '', draft);
    select(true);
  }
  function pick(next?: LibraryGuide) {
    setItem(next);
    setDraft(drafts.current.get(next?.id ?? '') ?? startDraft(next, false));
    select(false);
  }
  if (selecting)
    return <GuideStart filter={filter} guides={props.guides} pick={pick} cancel={props.cancel} />;
  return (
    <EditorForm
      {...props}
      item={item}
      draft={draft}
      swap={swap}
      change={(patch) => setDraft((old) => ({ ...old, ...patch }))}
    />
  );
}

const useLabel = { center: '保存并新建作品', creation: '保存并选用', work: '保存并用于此作品' };

function EditorForm({
  item,
  draft,
  change,
  swap,
  editing,
  origin,
  send,
  choose,
  cancel,
  back,
}: Props & {
  item: LibraryGuide | undefined;
  draft: GuideDraft;
  swap: () => void;
  change: (patch: Partial<GuideDraft>) => void;
}) {
  const [reading, read] = useState(false);
  const [saving, saveMode] = useState<'save' | 'apply'>();
  // 保存与选用是两次独立请求。若第二次失败，重试时更新刚保存的副本，不创建同名条目。
  const [savedId, setSavedId] = useState(editing ? item?.id : undefined);
  const body = guideBody(draft, !!item?.design);
  const message = !body
    ? '写一句指导就能保存'
    : body.length > 4000
      ? '合计超出 ' + (body.length - 4000) + ' 个字符，请精简指导'
      : '';
  const busy = !!saving || reading;
  async function save(mode: 'save' | 'apply') {
    if (busy || message) return;
    const guide = guideFromDraft(draft, item, savedId ?? crypto.randomUUID());
    saveMode(mode);
    try {
      if (
        !(await send({
          type: 'save_creative_guide',
          guide,
          create: !savedId,
          preview: draft.media.preview,
        }))
      )
        return;
      setSavedId(guide.id);
      if (mode === 'apply' && !(await choose(guide))) return;
      back();
    } finally {
      saveMode(undefined);
    }
  }
  return (
    <div className={s.editor}>
      <div className={s.layout} inert={!!saving}>
        <GuideMedia
          draft={draft.media}
          change={(media) => change({ media })}
          busy={read}
          item={item}
          editing={editing}
        />
        <GuideFields
          draft={draft}
          change={change}
          item={item}
          editing={editing}
          swap={swap}
          reading={reading}
        />
      </div>
      <SaveBar
        origin={origin}
        editing={editing}
        message={message}
        busy={busy}
        saving={saving}
        save={save}
        prev={editing ? cancel : swap}
      />
    </div>
  );
}

function SaveBar({
  origin,
  editing,
  busy,
  saving,
  message,
  save,
  prev,
}: Pick<Props, 'origin' | 'editing'> & {
  busy: boolean;
  saving: 'save' | 'apply' | undefined;
  message: string;
  save: (mode: 'save' | 'apply') => void;
  prev: () => void;
}) {
  const disabled = busy || !!message;
  const onlySave = origin === 'center' && editing;
  return (
    <div className={s.footer}>
      <Button disabled={busy} onClick={prev}>
        {editing ? '取消' : '上一步'}
      </Button>
      <small role="status">{message || footerNote(origin, editing)}</small>
      {origin !== 'creation' && !onlySave && (
        <Button onClick={() => save('save')} disabled={disabled}>
          {saving === 'save' ? '正在保存…' : origin === 'work' ? '仅保存' : '保存到我的模板'}
        </Button>
      )}
      <Button
        size="md"
        variant="primary"
        onClick={() => save(onlySave ? 'save' : 'apply')}
        disabled={disabled}
      >
        {saving === 'apply' || (saving === 'save' && onlySave)
          ? '正在保存…'
          : onlySave
            ? '保存'
            : useLabel[origin]}
      </Button>
    </div>
  );
}

function footerNote(origin: Props['origin'], editing: boolean) {
  if (origin === 'work') return '用于此作品后，从下一轮对话起生效。';
  if (editing) return '已使用它的作品不受影响。';
  return '';
}
