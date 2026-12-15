type ReadonlyTree<T> = T extends object ? { readonly [K in keyof T]: ReadonlyTree<T[K]> } : T;

/** 对解析后的 JSON 副本递归冻结，使传出的快照在类型与运行时均为深只读。 */
export function freezeTree<T>(value: T): ReadonlyTree<T>;
export function freezeTree(value: unknown): unknown {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) freezeTree(item);
    Object.freeze(value);
  }
  return value;
}
