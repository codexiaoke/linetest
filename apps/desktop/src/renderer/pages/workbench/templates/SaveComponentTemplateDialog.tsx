import { useState } from 'react';
import { ComponentTemplateMetaSchema, type TemplateGenre } from '@linetest/contracts';
import { activeTake, type ClipView, type Send } from '../../../shared/model';
import { Button, FieldLabel, Select } from '../../../shared/ui';
import { genres, SaveTemplateDialog } from './SaveTemplateDialog';
import s from './SaveTemplateDialog.module.css';

const categories = [
  { value: 'kinetic', label: '动感视觉' },
  { value: 'bento', label: '分格排版' },
  { value: 'talking_head', label: '口播' },
  { value: 'product', label: '产品展示' },
  { value: 'vlog', label: '旅行日记' },
  { value: 'overlay', label: '透明包装' },
  { value: 'stage', label: '动效舞台' },
  { value: 'principle', label: '原理讲解' },
  { value: 'container', label: '素材容器' },
];

/** 只预览参数名，宿主按当前候选读取源码、解析变量并生成参数声明。 */
export function SaveComponentTemplateDialog({
  clip,
  send,
  close,
}: {
  clip: ClipView;
  send: Send;
  close: () => void;
}) {
  const [selected, setSelected] = useState<TemplateGenre[]>(['general']);
  const take = activeTake(clip);
  if (take?.payload.kind !== 'custom_scene') return null;
  const keys = Object.keys(take.payload.props ?? {});
  return (
    <SaveTemplateDialog
      defaults={{
        name: clip.title.trim() || '我的画件',
        tagline: '自定义动态画面',
        description: '沿用当前画面的布局与动效，可替换画面参数。',
      }}
      close={close}
      disabled={!selected.length}
      save={(details, fields) =>
        send({
          type: 'save_clip_as_component_template',
          clipId: clip.id,
          takeId: take.id,
          ...details,
          category: ComponentTemplateMetaSchema.shape.category.parse(fields.get('category')),
          genres: selected,
        })
      }
    >
      <FieldLabel>
        分类
        <Select aria-label="分类" name="category" options={categories} defaultValue="kinetic" />
      </FieldLabel>
      <div role="group" aria-label="题材标签">
        <small>题材标签（选 1 至 6 项）</small>
        <div className={s.chips}>
          {genres.map(({ value, label }) => {
            const active = selected.includes(value);
            return (
              <Button
                key={value}
                size="xs"
                variant="subtle"
                aria-pressed={active}
                disabled={!active && selected.length >= 6}
                onClick={() =>
                  setSelected(active ? selected.filter((g) => g !== value) : [...selected, value])
                }
              >
                {label}
              </Button>
            );
          })}
        </div>
      </div>
      <div className={s.preview}>
        <strong>参数预览</strong>
        <span>{keys.join('、') || '暂无参数'}</span>
        <small>保存时自动提取参数，并检查 16:9 和 9:16 下同一帧重复渲染的结果是否一致。</small>
      </div>
    </SaveTemplateDialog>
  );
}
