import { win32 } from 'node:path';

// 自由文本和 JSON 默认参数也能携带本机路径，不能只依赖严格对象拒绝额外字段。
function containsLocalPath(value: string) {
  return (
    win32.isAbsolute(value.trim()) ||
    /file:\/+|\b[a-z]:[\\/]|\\\\[^\\]+\\/iu.test(value) ||
    // 中文说明可能紧贴路径；避免把“通过/拒绝/补采”和许可证网址当成本机文件。
    /(?:[\s"'(（=:：]\/[^\s/]+|[\p{Script=Han}]\/[a-z_.][\w.-]*)\/\S/iu.test(value)
  );
}

/** 在元数据进入目录前拒绝包含本机路径的条目（含嵌套参数键），错误不回显原文。 */
export function assertPortableMetadata(value: unknown): void {
  if (typeof value === 'string' && containsLocalPath(value))
    throw new Error('模板信息不能包含本机路径');
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      assertPortableMetadata(key);
      assertPortableMetadata(child);
    }
  }
}
