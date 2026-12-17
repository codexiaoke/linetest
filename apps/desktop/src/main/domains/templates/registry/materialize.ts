import {
  CustomSceneSchema,
  isContainerTemplateId,
  isOverlayTemplateId,
  isSceneTemplateId,
  resolveTemplateProps,
  type ComponentTemplateMeta,
  type CustomScene,
  type CustomSceneRuntime,
  type TemplateId,
  type TemplatePropField,
  type WorkVariable,
} from '@linetest/contracts';
import type { ContainerLayout } from '@linetest/scene-runtime';
import { z } from 'zod';
import { buildWorkTemplate } from '../stage/scene-templates.js';
import type { UserTemplateCatalogProvider } from './user-provider.js';

/** 画件物化不执行脚本、不写作品。props 保留变量引用，容器还需原有双画幅布局来定位素材。 */
export interface MaterializedComponentResult {
  readonly runtime: CustomSceneRuntime;
  readonly source: string;
  readonly props: CustomScene['props'];
  readonly durationTicks: number;
  readonly opaqueBackdrop: boolean;
  readonly layout?: ContainerLayout;
}

/** 变量仅用于校验当前值；候选保存原引用，后续仍可随作品变量刷新。 */
export interface MaterializeComponentInput {
  templateId: TemplateId;
  props?: Record<string, unknown>;
  variables?: readonly WorkVariable[];
  clipTitle?: string;
}

/** 外部内置画件未命中时须返回 undefined，让既有物化器继续按登记 ID 查找。 */
export type HtmlMaterializer = (
  id: TemplateId,
  props?: Record<string, unknown>,
  variables?: readonly WorkVariable[],
  clipTitle?: string,
) => MaterializedComponentResult | undefined;

function scalarFieldSchema(field: {
  type: 'string' | 'number' | 'boolean' | 'color' | 'enum';
  options?: readonly string[] | undefined;
  min?: number | undefined;
  max?: number | undefined;
}) {
  switch (field.type) {
    case 'string':
      return z.string();
    case 'boolean':
      return z.boolean();
    case 'color':
      return z.string().regex(/^#(?:[a-f\d]{6}|[a-f\d]{8})$/i);
    case 'enum':
      return field.options ? z.enum(field.options) : z.string();
    case 'number': {
      let number = z.number();
      if (field.min !== undefined) number = number.min(field.min);
      if (field.max !== undefined) number = number.max(field.max);
      return number;
    }
  }
}

function fieldSchema(field: TemplatePropField) {
  if (field.type === 'string_list') return z.array(z.string());
  if (field.type === 'object_list') {
    const shape = Object.fromEntries(
      (field.itemFields ?? []).map((sub) => {
        const base = scalarFieldSchema(sub);
        return [sub.key, sub.required ? base : base.optional()];
      }),
    );
    let array = z.array(z.strictObject(shape));
    if (field.min !== undefined) array = array.min(field.min);
    if (field.max !== undefined) array = array.max(field.max);
    return array;
  }
  return scalarFieldSchema({
    type: field.type,
    options: field.options,
    min: field.min,
    max: field.max,
  });
}

function userProps(meta: ComponentTemplateMeta, input: MaterializeComponentInput) {
  const fields = new Map(meta.propsFields.map((field) => [field.key, field]));
  const defaults = Object.fromEntries(
    meta.propsFields
      .filter((field) => field.defaultValue !== undefined)
      .map((field) => [field.key, field.defaultValue]),
  );
  const props = CustomSceneSchema.shape.props.parse({
    ...defaults,
    ...meta.defaultProps,
    ...input.props,
  });
  const values = resolveTemplateProps(meta.id, props, input.variables);
  for (const key of Object.keys(props)) {
    if (fields.size && !fields.has(key) && !Object.hasOwn(meta.defaultProps, key))
      throw new Error('画件未声明参数：' + key);
  }
  for (const field of fields.values()) {
    if (!field.required && !Object.hasOwn(values, field.key)) continue;
    if (
      !Object.hasOwn(values, field.key) ||
      !fieldSchema(field).safeParse(values[field.key]).success
    )
      throw new Error('画件参数无效：' + field.label);
  }
  return props;
}

/** 个人源码、外部 HTML、旧版画件依次尝试。参数校验失败不能悄悄回退到另一个同名模板。 */
export function materialize(
  input: MaterializeComponentInput,
  userProvider?: UserTemplateCatalogProvider,
  htmlMaterializer?: HtmlMaterializer,
): MaterializedComponentResult {
  const { templateId, props, variables, clipTitle } = input;
  const user = userProvider?.resolveUserComponentSource(templateId);
  if (user)
    return {
      runtime: user.runtime,
      source: user.source,
      props: userProps(user.meta, input),
      durationTicks: user.meta.defaultDurationTicks,
      opaqueBackdrop: user.meta.opaqueBackdrop,
    };
  const html = htmlMaterializer?.(templateId, props, variables, clipTitle);
  if (html) return html;
  if (!isSceneTemplateId(templateId)) throw new Error('未找到可物化的画件模板：' + templateId);
  const checked = props === undefined ? undefined : CustomSceneSchema.shape.props.parse(props);
  const built = buildWorkTemplate(templateId, checked, variables, clipTitle ?? templateId);
  return {
    runtime: built.meta.runtime,
    source: built.code,
    props: built.storedProps,
    durationTicks: built.meta.durationTicks,
    opaqueBackdrop: !isOverlayTemplateId(templateId) && !isContainerTemplateId(templateId),
    ...('layout' in built ? { layout: built.layout } : {}),
  };
}
