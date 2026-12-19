import { useRef } from 'react';
import { ArrowDown01Icon, Layers01Icon } from '@hugeicons/core-free-icons';
import {
  BUILTIN_HTML_TEMPLATE_METAS,
  findBuiltinStyleKit,
  GuideCategorySchema,
  type LibraryGuide,
  type AspectRatio,
} from '@linetest/contracts';
import { Button } from '../controls/Button';
import { TextField, TextArea, FieldLabel } from '../controls/Field';
import { Select } from '../Select';
import { Switch } from '../controls/Switch';
import { SegmentedControl } from '../controls/SegmentedControl';
import { Icon } from '../primitives/Icon';
import { Disclosure } from '../overlays/Disclosure';
import type { GuideDraft } from './guide-draft';
import s from './GuideEditor.module.css';

type Fields = {
  draft: GuideDraft;
  change: (patch: Partial<GuideDraft>) => void;
};

/** 画幅只决定新建作品的默认值。展示模板实际绑定的画件和印色，不从封面猜测。 */
function Inheritance({
  design,
  draft,
  change,
}: Fields & { design: NonNullable<LibraryGuide['design']> }) {
  const kit = findBuiltinStyleKit(design.styleKitId);
  const meta = BUILTIN_HTML_TEMPLATE_METAS.find((item) => item.id === design.componentId);
  const palette = kit?.palettePreview;
  return (
    <div className={s.settings}>
      <div className={s.row}>
        <strong>沿用排版和动效</strong>
        <Switch
          aria-label="沿用排版和动效"
          checked={draft.inherit}
          onChange={(inherit) => change({ inherit })}
        />
      </div>
      {draft.inherit ? (
        <div className={s.row}>
          <div className={s.kit}>
            {palette && (
              <span className={s.palette} aria-hidden="true">
                {[palette.accent, palette.foreground, palette.background].map((color, i) => (
                  <i key={i} style={{ backgroundColor: color }} />
                ))}
              </span>
            )}
            {meta?.name} · {kit?.name}
          </div>
          <SegmentedControl<AspectRatio>
            label="默认画幅"
            value={draft.aspect}
            onChange={(aspect) => change({ aspect })}
            options={[
              { value: '9:16', label: '竖屏 9:16' },
              { value: '16:9', label: '横屏 16:9' },
            ]}
          />
        </div>
      ) : (
        <small>只参考文字，导演会根据主题重新设计画面。</small>
      )}
    </div>
  );
}

/** 提示只插入可删改的文字，不给自然语言写作增加必填项。 */
function GuidePrompt({ draft, change, remix }: Fields & { remix: boolean }) {
  const input = useRef<HTMLTextAreaElement>(null);
  function insert(topic: string) {
    const field = input.current;
    if (!field) return;
    const prefix = draft.text.slice(0, field.selectionStart);
    const hint = (prefix && !prefix.endsWith('\n') ? '\n' : '') + topic + '：';
    const text = prefix + hint + draft.text.slice(field.selectionEnd);
    if (text.length > field.maxLength) return;
    change({ text });
    field.focus();
    const caret = prefix.length + hint.length;
    requestAnimationFrame(() => field.setSelectionRange(caret, caret));
  }
  const topics = remix
    ? ['主标题', '主物件', '配色', '节奏', '不要']
    : ['节奏', '镜头', '旁白语气', '音乐', '字幕'];
  return (
    <div className={s.prompt}>
      <FieldLabel>
        {remix ? '你想改什么？' : '想让导演怎么拍、怎么剪？'}
        <TextArea
          ref={input}
          autoFocus
          rows={5}
          value={draft.text}
          maxLength={4000}
          onChange={(e) => change({ text: e.target.value })}
          placeholder={
            remix
              ? '比如，保留原来的节奏，换成我的主题和配色。'
              : '比如，多用缓慢推进的镜头，保留环境声，旁白像朋友聊天。'
          }
        />
      </FieldLabel>
      <div className={s.hints} role="group" aria-label="写作提示">
        {topics.map((topic) => (
          <Button key={topic} onClick={() => insert(topic)}>
            {topic}
          </Button>
        ))}
      </div>
    </div>
  );
}

/** 只在改编时折叠已有指导，手写模板仍直接编辑全文。 */
export function GuideFields({
  draft,
  change,
  item,
  editing,
  swap,
  reading,
}: Fields & {
  item: LibraryGuide | undefined;
  editing: boolean;
  swap: () => void;
  reading: boolean;
}) {
  const { remix } = draft;
  return (
    <div className={s.fields}>
      {!editing && (
        <Button className={s.source} disabled={reading} onClick={swap} aria-label="更换底稿">
          <Icon icon={Layers01Icon} size={15} />
          <span>{item ? '基于「' + item.name + '」' : '空白模板'}</span>
          <Icon icon={ArrowDown01Icon} size={14} />
        </Button>
      )}
      <div className={s.info}>
        <div className={s.name}>
          <TextField
            aria-label="模板名称"
            value={draft.name}
            maxLength={60}
            placeholder="模板名称（留空自动取名）"
            onChange={(e) => change({ name: e.target.value })}
          />
          <Select
            aria-label="模板分类"
            value={draft.category ?? ''}
            options={[
              { value: '', label: '未分类' },
              ...GuideCategorySchema.options.map((value) => ({ value, label: value })),
            ]}
            onChange={(value) =>
              change({ category: value ? GuideCategorySchema.parse(value) : undefined })
            }
          />
        </div>
        <TextField
          aria-label="简介"
          value={draft.description}
          maxLength={240}
          placeholder="适合什么样的视频？（选填）"
          onChange={(e) => change({ description: e.target.value })}
        />
      </div>
      {item?.design ? (
        <Inheritance design={item.design} draft={draft} change={change} />
      ) : (
        <small className={s.explain}>
          导演会根据文字重新设计画面。
          {!editing && (
            <Button disabled={reading} onClick={swap}>
              选择带排版的底稿
            </Button>
          )}
        </small>
      )}
      <GuidePrompt draft={draft} change={change} remix={remix} />
      {remix && (
        <Disclosure title={'原模板指导 · ' + draft.reference.length + ' 字符'}>
          <TextArea
            aria-label="原模板指导"
            rows={8}
            value={draft.reference}
            maxLength={4000}
            onChange={(e) => change({ reference: e.target.value })}
          />
        </Disclosure>
      )}
    </div>
  );
}
