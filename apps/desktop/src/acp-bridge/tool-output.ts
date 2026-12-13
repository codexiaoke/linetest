// 系统异常、第三方驱动和渲染诊断都可能夹带宿主路径。含路径的诊断整条替换，
// 避免只消掉分隔符前一段，泄露空格、换行或引号后的用户名与父目录。
const localPath =
  /(?:file:\/|(?<![a-z])[a-z]:[\\/]|\\\\|(?:^|[\s"'=:(（：,，])\/(?![/\s])|\/(?:Users|home|private|tmp|Volumes)\/)/i;

/** 透传业务错误，隐藏系统路径。主进程与 stdio 参数校验共用同一出口。 */
export function publicToolError(error: unknown): string {
  const message = error instanceof Error ? error.message : '工具调用失败';
  return localPath.test(message) ? '工具调用失败，请检查本地文件和服务配置' : message;
}

/** 成功回执也可能带局部失败、插件字段和出处说明。二进制图像不参与路径判断。 */
export function publicToolField(key: string, value: unknown): unknown {
  if (typeof value !== 'string' || key === 'data') return value;
  if (
    ['message', 'reason', 'error', 'warning', 'diagnostics'].includes(key) &&
    localPath.test(value)
  )
    return '本地文件或服务异常';
  if (/^(?:file|origin|.*path)$/i.test(key) && /^(?:file:|\/|[a-z]:[\\/]|\\\\)/i.test(value))
    return value.split(/[\\/]/).at(-1) || '未命名文件';
  if (/^(?:file:\/|\/(?![/*\s])|[a-z]:[\\/]|\\\\)/i.test(value)) return '已隐藏本地路径';
  if (
    ['origin', 'licenseNote', 'title', 'clipTitle', 'label', 'summary'].includes(key) &&
    localPath.test(value)
  )
    return '已隐藏本地路径';
  return value;
}
