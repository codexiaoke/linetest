import type {
  ContainerTemplateId,
  OverlayTemplateId,
  PrincipleTemplateId,
  SceneTemplateId,
  VideoToolInput,
} from '@linetest/contracts';
import blueprintOrbitSource from './sources/canvas-blueprint-orbit.tpl.js?raw';
import chapterTitleSource from './sources/canvas-chapter-title.tpl.js?raw';
import corkboardStageSource from './sources/canvas-corkboard-stage.tpl.js?raw';
import flowPipelineSource from './sources/canvas-flow-pipeline.tpl.js?raw';
import metricHeroSource from './sources/canvas-metric-hero.tpl.js?raw';
import wishPondStageSource from './sources/canvas-wish-pond-stage.tpl.js?raw';
import heroStageSource from './sources/three-hero-stage.tpl.js?raw';

type SceneProps = VideoToolInput<'propose_custom_scene'>['props'];

/** 独立舞台模板 ID（排除容器、原理与透明包装模板）。 */
export type StageTemplateId = Exclude<
  SceneTemplateId,
  ContainerTemplateId | PrincipleTemplateId | OverlayTemplateId
>;

interface StageTemplateDefinition {
  readonly body: string;
  readonly defaultProps: SceneProps;
}

/** 7 套舞台模板的原始渲染正文与默认参数表。 */
export const STAGE_TEMPLATE_DEFINITIONS: Readonly<
  Record<StageTemplateId, StageTemplateDefinition>
> = {
  three_hero_stage: {
    body: heroStageSource,
    defaultProps: {},
  },
  canvas_blueprint_orbit: {
    body: blueprintOrbitSource,
    defaultProps: { title: '轨道结构', subtitle: '八面体投影研究' },
  },
  canvas_corkboard_stage: {
    body: corkboardStageSource,
    defaultProps: {
      title: '需求优先级权衡',
      leftLabel: 'P0 核心痛点',
      rightLabel: 'P2 锦上添花',
      tilt: '-0.18',
    },
  },
  canvas_wish_pond_stage: {
    body: wishPondStageSource,
    defaultProps: {
      badge: 'STORY',
      title: '从模糊愿望到清晰架构',
      subtitle: '2.5D 贴纸风叙事舞台 · 逐帧确定性渲染',
    },
  },
  canvas_chapter_title: {
    body: chapterTitleSource,
    defaultProps: {
      eyebrow: 'CHAPTER 01',
      title: '核心原理解析',
      subtitle: '3 秒抛问题，再拆解真实证据',
      icon: 'spark',
    },
  },
  canvas_metric_hero: {
    body: metricHeroSource,
    defaultProps: {
      title: '核心指标反差对比',
      beforeLabel: '优化前',
      beforeValue: '6.87 ms',
      beforeRatio: 0.92,
      afterLabel: '优化后',
      afterValue: '0.045 ms',
      afterRatio: 0.14,
      deltaBadge: '差距 150×',
      icon: 'trending',
    },
  },
  canvas_flow_pipeline: {
    body: flowPipelineSource,
    defaultProps: {
      title: '系统数据流转架构',
      nodes: [
        { label: '输入请求', icon: 'globe' },
        { label: '缓存层', icon: 'memory' },
        { label: '计算核心', icon: 'cpu' },
        { label: '持久存储', icon: 'database' },
      ],
    },
  },
};
