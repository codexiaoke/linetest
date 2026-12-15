import { z } from 'zod';
import {
  hasVariableReference,
  resolveVariableFields,
  type WorkVariable,
} from '../shared/variables-schema.js';
import {
  ContainerTemplateSchemas,
  validateOverlayTemplateProps,
} from '../templates/overlay-templates.js';
import {
  isPrincipleTemplateId,
  validatePrincipleTemplateProps,
} from '../templates/principle-templates.js';
import {
  isContainerTemplateId,
  isOverlayTemplateId,
  type SceneTemplateId,
} from '../templates/scene-template-meta.js';
import type { ClipPayload, CustomScene } from './payload.js';

function* variableFields(
  value: unknown,
  path: string[] = [],
): Generator<{ id: string; path: string[] }> {
  if (!value || typeof value !== 'object') return;
  if ('$var' in value && typeof value.$var === 'string') {
    yield { id: value.$var, path };
    return;
  }
  for (const [key, child] of Object.entries(value)) yield* variableFields(child, [...path, key]);
}

type ReferencePayload =
  | { kind: 'custom_scene'; templateId?: SceneTemplateId | undefined; props: unknown }
  | { kind: 'primitive_scene'; objects: readonly { id: string }[] }
  | { kind: Exclude<ClipPayload['kind'], 'custom_scene' | 'primitive_scene'> };

function* takeVariableReferences(
  takeId: string,
  payload: ReferencePayload,
): Generator<{ id: string; takeId: string; elementId?: string; path: string[] }> {
  if (payload.kind === 'custom_scene' && payload.templateId) {
    for (const field of variableFields(payload.props)) yield { ...field, takeId };
    return;
  }
  if (payload.kind !== 'primitive_scene') return;
  for (const object of payload.objects) {
    for (const field of variableFields(object)) yield { ...field, takeId, elementId: object.id };
  }
}

/** 包括备选版本；按候选、原语对象和字段路径定位绑定，手写源码的 JSON 不参与索引。 */
export function* clipVariableReferences(clip: {
  takes: readonly { id: string; payload: ReferencePayload }[];
}): Generator<{ id: string; takeId: string; elementId?: string; path: string[] }> {
  for (const { id: takeId, payload } of clip.takes) {
    yield* takeVariableReferences(takeId, payload);
  }
}

// 舞台模板原本只做浅合并。仅限制新绑定，不收紧旧作品的字面量。
const STAGE_FIELDS = {
  three_hero_stage: [],
  canvas_blueprint_orbit: ['title', 'subtitle'],
  canvas_corkboard_stage: ['title', 'leftLabel', 'rightLabel', 'tilt'],
  canvas_wish_pond_stage: ['badge', 'title', 'subtitle'],
  canvas_chapter_title: ['eyebrow', 'title', 'subtitle'],
  canvas_metric_hero: [
    'title',
    'beforeLabel',
    'beforeValue',
    'beforeRatio',
    'afterLabel',
    'afterValue',
    'afterRatio',
    'deltaBadge',
  ],
  canvas_flow_pipeline: ['title', 'nodes[].label'],
} as const;

const DISALLOWED_BINDING_PATH =
  /\.(placement|direction|revealMode|mode|tone|state|steps|stepMode|kind|accentColor)$|\.cells\[\d+\](?:\[\d+\])?$/;

function checkStageFieldBinding(
  templateId: keyof typeof STAGE_FIELDS,
  path: string,
  value: WorkVariable['value'],
): void {
  const key = path.slice('props.'.length).replace(/\[\d+\]/g, '[]');
  const fields: readonly string[] = STAGE_FIELDS[templateId];
  if (!fields.includes(key)) throw new Error(path + ' 不是可绑定的舞台参数');
  if (key === 'beforeValue' || key === 'afterValue') return;
  const numeric = ['tilt', 'beforeRatio', 'afterRatio'].includes(key);
  if (typeof value !== (numeric ? 'number' : 'string')) {
    throw new Error(path + (numeric ? ' 必须为数字' : ' 必须为文字'));
  }
}

type Props = CustomScene['props'];

/** 只对有绑定的模板重跑原完整契约，保留旧作品已有的默认值和兼容行为。 */
export function resolveTemplateProps(
  templateId: SceneTemplateId | undefined,
  props: Props,
  variables: readonly WorkVariable[] | undefined,
): Props {
  // 旧手写画面可自由使用 $var 键。只有新提案限制该键，读取和准备旧作品时原样传递。
  if (!templateId || !hasVariableReference(props)) return props;
  const result = resolveVariableFields(props, variables, 'props', (path, value) => {
    if (DISALLOWED_BINDING_PATH.test(path)) {
      throw new Error(path + ' 不是可绑定的文字或数值字段');
    }
    if (
      !isOverlayTemplateId(templateId) &&
      !isContainerTemplateId(templateId) &&
      !isPrincipleTemplateId(templateId)
    ) {
      checkStageFieldBinding(templateId, path, value);
    }
  });
  if (isOverlayTemplateId(templateId) || isPrincipleTemplateId(templateId)) {
    const parsed = isOverlayTemplateId(templateId)
      ? validateOverlayTemplateProps(templateId, result)
      : validatePrincipleTemplateProps(templateId, result);
    if (!parsed.ok) throw new Error(parsed.message);
    return parsed.data as Props;
  }
  if (isContainerTemplateId(templateId)) {
    const parsed = ContainerTemplateSchemas[templateId].safeParse(result, {
      error: z.locales.zhCN().localeError,
    });
    if (!parsed.success) {
      throw new Error(
        parsed.error.issues.map((i) => 'props.' + i.path.join('.') + '：' + i.message).join('；'),
      );
    }
    return parsed.data as Props;
  }
  return result as Props;
}
