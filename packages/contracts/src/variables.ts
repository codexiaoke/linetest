import { z } from 'zod';
import { IdSchema } from './fields.js';
import { ContainerTemplateSchemas, validateOverlayTemplateProps } from './overlay-templates.js';
import type { ClipPayload, CustomScene } from './payload.js';
import { isPrincipleTemplateId, validatePrincipleTemplateProps } from './principle-templates.js';
import {
  isContainerTemplateId,
  isOverlayTemplateId,
  type SceneTemplateId,
} from './scene-template-meta.js';

/** 作品数据只保存字面量，变量间不能再引用，求值不依赖顺序。 */
export const WorkVariableSchema = z.strictObject({
  id: IdSchema,
  label: IdSchema,
  value: z.union([z.string(), z.number()]),
});
/** 同一作品中按稳定 ID 寻址，改显示名不会使绑定失效。 */
export type WorkVariable = z.infer<typeof WorkVariableSchema>;
/** 只能整字段引用；附带其他键的对象不是合法引用。 */
export const VariableReferenceSchema = z.strictObject({ $var: IdSchema });

/** 仅访问 JSON 中的对象键，字面量字符串（含花括号）永远原样保留。 */
export function hasVariableReference(value: unknown): boolean {
  return (
    !!value &&
    typeof value === 'object' &&
    (Object.hasOwn(value, '$var') || Object.values(value).some(hasVariableReference))
  );
}

function* variableFields(
  value: unknown,
  path: string[] = [],
): Generator<{ id: string; path: string[] }> {
  if (!value || typeof value !== 'object') return;
  if ('$var' in value && typeof value.$var === 'string') yield { id: value.$var, path };
  else
    for (const [key, child] of Object.entries(value)) yield* variableFields(child, [...path, key]);
}

// 仅读取引用所在的字段，兼容工作台的深只读快照。
type ReferencePayload =
  | { kind: 'custom_scene'; templateId?: SceneTemplateId | undefined; props: unknown }
  | { kind: 'primitive_scene'; objects: readonly { id: string }[] }
  | { kind: Exclude<ClipPayload['kind'], 'custom_scene' | 'primitive_scene'> };

/** 包括备选版本；按候选、原语对象和字段路径定位绑定，手写源码的 JSON 不参与索引。 */
export function* clipVariableReferences(clip: {
  takes: readonly { id: string; payload: ReferencePayload }[];
}): Generator<{ id: string; takeId: string; elementId?: string; path: string[] }> {
  for (const { id: takeId, payload } of clip.takes) {
    if (payload.kind === 'custom_scene' && payload.templateId) {
      for (const field of variableFields(payload.props)) yield { ...field, takeId };
    } else if (payload.kind === 'primitive_scene') {
      for (const object of payload.objects)
        for (const field of variableFields(object))
          yield { ...field, takeId, elementId: object.id };
    }
  }
}

/** 在新副本中按原类型替换，拒绝缺失和畸形引用，错误路径相对候选负载。 */
export function resolveVariableFields(
  input: unknown,
  variables: readonly WorkVariable[] | undefined,
  root: string,
  checkField?: (path: string, value: WorkVariable['value']) => void,
): unknown {
  const values = new Map(variables?.map(({ id, value }) => [id, value]));
  function resolve(raw: unknown, path: string): unknown {
    if (!raw || typeof raw !== 'object') return raw;
    if (Array.isArray(raw)) return raw.map((item, i) => resolve(item, path + '[' + i + ']'));
    if (Object.hasOwn(raw, '$var')) {
      const ref = VariableReferenceSchema.safeParse(raw);
      if (!ref.success) throw new Error(path + ' 必须是仅含 $var 的完整引用');
      const value = values.get(ref.data.$var);
      if (value === undefined)
        throw new Error(path + ' 引用了不存在的变量「' + ref.data.$var + '」');
      checkField?.(path, value);
      return value;
    }
    return Object.fromEntries(
      Object.entries(raw).map(([key, value]) => [key, resolve(value, path + '.' + key)]),
    );
  }
  return resolve(input, root);
}

// 舞台模板原本只做浅合并。仅限制新绑定，不收紧旧作品的字面量。
const stageFields = {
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
    // 位置、方向等枚举控制构图或行为，尤其容器方向还与媒体轨变换共同固化，不能以文字代换。
    if (
      /\.(placement|direction|revealMode|mode|tone|state|steps|stepMode|kind|accentColor)$|\.cells\[\d+\](?:\[\d+\])?$/.test(
        path,
      )
    )
      throw new Error(path + ' 不是可绑定的文字或数值字段');
    if (
      !isOverlayTemplateId(templateId) &&
      !isContainerTemplateId(templateId) &&
      !isPrincipleTemplateId(templateId)
    ) {
      const key = path.slice('props.'.length).replace(/\[\d+\]/g, '[]');
      const fields: readonly string[] = stageFields[templateId];
      if (!fields.includes(key)) throw new Error(path + ' 不是可绑定的舞台参数');
      if (key === 'beforeValue' || key === 'afterValue') return;
      const numeric = ['tilt', 'beforeRatio', 'afterRatio'].includes(key);
      if (typeof value !== (numeric ? 'number' : 'string'))
        throw new Error(path + (numeric ? ' 必须为数字' : ' 必须为文字'));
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
    if (!parsed.success)
      throw new Error(
        parsed.error.issues.map((i) => 'props.' + i.path.join('.') + '：' + i.message).join('；'),
      );
    return parsed.data as Props;
  }
  return result as Props;
}
