import {
  TemplatePropFieldSchema,
  resolveTemplateProps,
  type ComponentTemplateMeta,
  type TemplatePropField,
  type WorkVisualTheme,
} from '@linetest/contracts';
import { assertPortableMetadata } from '../registry/metadata.js';

/** 仅传递画面求值所需的纯数据，工作线程不持有作品、目录或提供器。 */
export interface SceneInput {
  source: string;
  runtime: ComponentTemplateMeta['runtime'];
  props: ComponentTemplateMeta['defaultProps'];
  defaultDurationTicks: number;
  theme: WorkVisualTheme;
}

type Defaults = ComponentTemplateMeta['defaultProps'];

function infer(key: string, value: Defaults[string]): TemplatePropField[] {
  const type =
    Array.isArray(value) && value.every((item) => typeof item === 'string')
      ? 'string_list'
      : typeof value;
  if (!['string_list', 'boolean', 'string', 'number'].includes(type)) return [];
  return [
    TemplatePropFieldSchema.parse({ key, label: key, type, required: false, defaultValue: value }),
  ];
}

/** 字段默认值与物化时的覆盖顺序一致，校验完整默认参数，未开放编辑的嵌套数据仍可保留。 */
export function alignProps(defaults: Defaults, fields?: TemplatePropField[]) {
  assertPortableMetadata({ defaults, fields });
  const defaultProps = { ...defaults };
  const keys = new Set<string>();
  const declared =
    fields ??
    Object.entries(defaults)
      .flatMap(([key, value]) => infer(key, value))
      .slice(0, 24);
  const propsFields = declared.map((field) => {
    const { key } = TemplatePropFieldSchema.parse(field);
    if (keys.has(key) || key === '__proto__') throw new Error('画件参数标识无效或重复');
    keys.add(key);
    const value = Object.hasOwn(defaultProps, key) ? defaultProps[key] : field.defaultValue;
    if (value === undefined) {
      if (field.required) throw new Error('画件缺少必填参数：' + key);
      return field;
    }
    if (
      field.type === 'color' &&
      (typeof value !== 'string' || !/^#(?:[a-f\d]{6}|[a-f\d]{8})$/i.test(value))
    )
      throw new Error('画件颜色参数无效');
    defaultProps[key] = value;
    return TemplatePropFieldSchema.parse({ ...field, defaultValue: value });
  });
  // 个人模板不能依赖原作品独有的变量表。
  resolveTemplateProps('user_template', defaultProps, undefined);
  return { defaultProps, propsFields };
}
