import {
  BUILTIN_HTML_TEMPLATE_METAS,
  BuiltinHtmlTemplateIdSchema,
  ComponentTemplateMetaSchema,
  type ComponentTemplateMeta,
} from '@linetest/contracts';
import { fields, propsSchema } from './props-schemas.js';

/** 只补齐内置目录缺少的编辑字段，时长、轨道、题材和底板以契约为准。 */
export const BUILTIN_HTML_COMPONENTS: readonly ComponentTemplateMeta[] = Object.freeze(
  BUILTIN_HTML_TEMPLATE_METAS.map((meta) => {
    const id = BuiltinHtmlTemplateIdSchema.parse(meta.id);
    const propsFields = fields[id];
    const placementOptions = propsFields.find((field) => field.key === 'placement')?.options;
    return ComponentTemplateMetaSchema.parse({
      ...meta,
      propsFields,
      ...(meta.supportsAutoPlacement && placementOptions?.length
        ? { placementOptions: [...placementOptions] }
        : {}),
      defaultProps: propsSchema(id).parse({}),
    });
  }),
);
