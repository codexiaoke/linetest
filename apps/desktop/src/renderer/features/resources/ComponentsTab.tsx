import { SCENE_TEMPLATE_CATALOG, type SceneTemplateCategory } from '@linetest/contracts';
import {
  DashboardSpeed02Icon,
  FunctionIcon,
  MountainIcon,
  Orbit01Icon,
} from '@hugeicons/core-free-icons';
import { Icon } from '../../shared/ui';
import { ELEMENT_CLIP_NAMES, type ElementClipKind } from '../../shared/model';
import { GalleryCard } from './GalleryCard';
import { PrimitivePreviewIcon, SceneTemplatePreviewIcon } from './PrimitivePreviewIcon';
import s from './ComponentsTab.module.css';

const ELEMENT_GROUPS: readonly { title: string; kinds: readonly ElementClipKind[] }[] = [
  { title: '数据与对比', kinds: ['data_chart', 'compare_table', 'metric_hud'] },
  { title: '贴纸与叙事', kinds: ['mascot_badge', 'kanban_board'] },
  { title: '媒体与引用', kinds: ['quote_card', 'pip_frame', 'callout_card', 'narration'] },
  {
    title: '代码与原理',
    kinds: [
      'code_stepper',
      'terminal_box',
      'diagram_graph',
      'queue_track',
      'matrix_grid',
      'math_formula',
    ],
  },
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

const COSMIC_WIDGETS = [
  { id: 'wire_sphere', description: '网格勾勒球面', label: '线框球体', icon: Orbit01Icon },
  {
    id: 'dial_gauge',
    description: '用表盘呈现数值',
    label: '刻度仪表',
    icon: DashboardSpeed02Icon,
  },
  { id: 'terrain_peak', description: '用线条描绘起伏', label: '地形山峰', icon: MountainIcon },
  { id: 'formula_card', description: '科技风公式面板', label: '科幻公式卡', icon: FunctionIcon },
] as const;

const TEMPLATE_SECTIONS: readonly {
  readonly category: SceneTemplateCategory;
  readonly title: string;
}[] = [
  { category: 'principle', title: '原理模板' },
  { category: 'stage', title: '3D 与动效舞台' },
  { category: 'overlay', title: '实拍透明包装' },
];

/** 按表达用途展示原语和模板，与时间轴的选中状态无关。 */
export function ComponentsTab() {
  return (
    <>
      {ELEMENT_GROUPS.map((group) => (
        <div key={group.title} className={s.section}>
          <h3>{group.title}</h3>
          <div className={s.library}>
            {group.kinds.map((kind) => (
              <GalleryCard
                key={kind}
                kind={kind}
                label={ELEMENT_CLIP_NAMES[kind]}
                description={DESCRIPTIONS[kind]}
              >
                <PrimitivePreviewIcon kind={kind} />
              </GalleryCard>
            ))}
          </div>
        </div>
      ))}
      {TEMPLATE_SECTIONS.map((section) => {
        const templates = SCENE_TEMPLATE_CATALOG.filter(
          (template) => template.category === section.category,
        );
        if (templates.length === 0) return null;
        return (
          <div key={section.category} className={s.section}>
            <h3>{section.title}</h3>
            <div className={s.library}>
              {templates.map((template) => (
                <GalleryCard
                  key={template.id}
                  kind={template.id}
                  label={template.label}
                  description={template.description}
                  runtime={template.runtime === 'three' ? 'Three.js' : 'Canvas 2D'}
                >
                  <SceneTemplatePreviewIcon kind={template.id} />
                </GalleryCard>
              ))}
            </div>
          </div>
        );
      })}
      <div className={s.section}>
        <h3>科幻原语</h3>
        <div className={s.library}>
          {COSMIC_WIDGETS.map((widget) => (
            <GalleryCard
              key={widget.id}
              kind={widget.id}
              label={widget.label}
              description={widget.description}
            >
              <Icon icon={widget.icon} size={23} />
            </GalleryCard>
          ))}
        </div>
      </div>
    </>
  );
}
