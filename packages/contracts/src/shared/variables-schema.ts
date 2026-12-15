import { z } from 'zod';
import { IdSchema } from './fields.js';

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
