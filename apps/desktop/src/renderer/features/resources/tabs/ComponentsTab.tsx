import { TICKS_PER_SECOND, type TrackKind } from '@linetest/contracts';
import { ELEMENT_CLIP_NAMES, type ElementClipKind } from '../../../shared/model';
import { Disclosure } from '../../../shared/ui';
import { GalleryCard } from '../components/GalleryCard';
import s from '../components/GalleryCard.module.css';
import { PrimitivePreviewIcon } from '../components/PrimitivePreviewIcon';
import { StyleKitsSection } from './StyleKitsSection';
import { TemplateGallerySection } from './TemplateGallerySection';
import type { ResourcePanelProps } from '../model/types';

const DEFAULT_ELEMENT_DURATION = 4 * TICKS_PER_SECOND;
const OVERLAY_PRIMITIVES = new Set<ElementClipKind>([
  'quote_card',
  'pip_frame',
  'mascot_badge',
  'callout_card',
  'math_formula',
]);

function primitiveTrackKind(kind: ElementClipKind): TrackKind {
  if (kind === 'narration') return 'voice';
  return OVERLAY_PRIMITIVES.has(kind) ? 'overlay' : 'main';
}

const CREATOR_ELEMENT_GROUPS: readonly { title: string; kinds: readonly ElementClipKind[] }[] = [
  { title: '常用标注与引用', kinds: ['callout_card', 'quote_card', 'pip_frame', 'narration'] },
  { title: '数据与对比', kinds: ['data_chart', 'compare_table', 'metric_hud'] },
  { title: '贴纸与叙事', kinds: ['mascot_badge', 'kanban_board'] },
];

const TECHNICAL_ELEMENTS: readonly ElementClipKind[] = [
  'code_stepper',
  'terminal_box',
  'diagram_graph',
  'queue_track',
  'matrix_grid',
  'math_formula',
];

const DESCRIPTIONS = {
  data_chart: '呈现数值变化',
  compare_table: '并排比较多项指标',
  metric_hud: '突出关键数字',
  mascot_badge: '用角色提示重点',
  kanban_board: '分栏梳理故事线',
  quote_card: '摘录原话与出处',
  pip_frame: '在主画面中嵌入小窗',
  callout_card: '标出讲解要点',
  narration: '随台词显示文字',
  code_stepper: '逐行高亮代码',
  terminal_box: '展示命令与输出',
  diagram_graph: '连线展示节点关系',
  queue_track: '演示队列进出',
  matrix_grid: '按行列展示数据',
  math_formula: '排版数学表达式',
};

/** 包装抽屉统一从模板目录渲染风格包与活跃画件，原语工具作为基础画板组件并列提供。 */
export function ComponentsTab(props: Partial<ResourcePanelProps>) {
  const editable = (props.view?.status ?? 'base') === 'base';
  return (
    <>
      <StyleKitsSection {...props} />
      <TemplateGallerySection {...props} />
      {CREATOR_ELEMENT_GROUPS.map((group) => (
        <div key={group.title} className={s.section}>
          <h3>{group.title}</h3>
          <div className={s.library}>
            {group.kinds.map((kind) => (
              <GalleryCard
                key={kind}
                kind={kind}
                label={ELEMENT_CLIP_NAMES[kind]}
                description={DESCRIPTIONS[kind]}
                dragPayload={
                  editable
                    ? {
                        kind: 'primitive',
                        clipKind: kind,
                        preferredTrackKind: primitiveTrackKind(kind),
                        durationTicks: DEFAULT_ELEMENT_DURATION,
                      }
                    : undefined
                }
              >
                <PrimitivePreviewIcon kind={kind} />
              </GalleryCard>
            ))}
          </div>
        </div>
      ))}
      <Disclosure title="进阶：代码、原理与 3D 舞台">
        <div className={s.section}>
          <h3>代码与原理</h3>
          <div className={s.library}>
            {TECHNICAL_ELEMENTS.map((kind) => (
              <GalleryCard
                key={kind}
                kind={kind}
                label={ELEMENT_CLIP_NAMES[kind]}
                description={DESCRIPTIONS[kind]}
                dragPayload={
                  editable
                    ? {
                        kind: 'primitive',
                        clipKind: kind,
                        preferredTrackKind: primitiveTrackKind(kind),
                        durationTicks: DEFAULT_ELEMENT_DURATION,
                      }
                    : undefined
                }
              >
                <PrimitivePreviewIcon kind={kind} />
              </GalleryCard>
            ))}
          </div>
        </div>
        <TemplateGallerySection {...props} advanced />
      </Disclosure>
    </>
  );
}
