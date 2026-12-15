import { COLOR_GRADE_PRESETS } from '@linetest/contracts';
import type { EffectPresetKind } from '../../../shared/model';
import { EffectPreviewIcon } from '../components/EffectPreviewIcon';
import { GalleryCard } from '../components/GalleryCard';
import s from '../components/GalleryCard.module.css';
import type { ResourcePanelProps } from '../model/types';

const EFFECT_GROUPS: readonly {
  readonly title: string;
  readonly items: readonly (readonly [EffectPresetKind, string, string])[];
}[] = [
  {
    title: '镜头运镜',
    items: [
      ['zoom', '镜头放大', '推近画面局部'],
      ['focus', '聚光', '压暗重点区域以外的画面'],
    ],
  },
  {
    title: '电影调色',
    items: COLOR_GRADE_PRESETS.map(
      ({ id, label, description }) => [`grade_${id}`, label, description] as const,
    ),
  },
  {
    title: '标注高亮',
    items: [
      ['annotation', '手绘圈注', '画圈标出重点'],
      ['highlighter', '荧光笔高亮', '用色带标记文字'],
      ['brace', '花括号标注', '归拢一组内容'],
      ['stamp', '印章标注', '盖章强调结论'],
    ],
  },
  {
    title: '演示与隐私',
    items: [
      ['cursor', '光标强调', '突出光标位置'],
      ['privacy', '隐私模糊', '模糊敏感区域'],
    ],
  },
];

/** 电影调色与特效既可点击交给导演，也可直接拖放到时间轴片段上生效。 */
export function EffectsTab(props?: Partial<ResourcePanelProps>) {
  const editable = (props?.view?.status ?? 'base') === 'base';
  return (
    <>
      {EFFECT_GROUPS.map((group) => (
        <div key={group.title} className={s.section}>
          <h3>{group.title}</h3>
          <div className={s.library}>
            {group.items.map(([kind, label, description]) => (
              <GalleryCard
                suffix="特效"
                key={kind}
                kind={kind}
                label={label}
                description={description}
                dragPayload={editable ? { kind: 'effect', effectKind: kind } : undefined}
              >
                <EffectPreviewIcon kind={kind} />
              </GalleryCard>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}
