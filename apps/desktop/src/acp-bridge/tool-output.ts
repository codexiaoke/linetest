// 系统异常、第三方驱动和渲染诊断都可能夹带宿主路径。含路径的诊断整条替换，
// 避免只消掉分隔符前一段，泄露空格、换行或引号后的用户名与父目录。
// UNC 要同时出现服务器和共享名，POSIX 要有独立根目录，避免误判转义、正则、XML 和网址。
const localPath =
  /file:\/|(?<![a-z])[a-z]:[\\/]|(?:^|[\s"'=:(（：,，])\\\\[a-z0-9._$-]+\\[a-z0-9._$ -]+|(?:^|[^a-z0-9_.-])\/(?:Users|home|private|tmp|var|etc|opt|usr|bin|sbin|System|Library|Volumes|Applications|cores|dev|proc|sys|mnt|media|srv|root|run|nix|snap)(?:\/|$)/i;

/** VM 内的 Error 与宿主原型不同，按消息字段读取两侧异常，空消息统一回退。 */
export function extractToolErrorMessage(error: unknown, fallback = '工具调用失败'): string {
  const message =
    typeof error === 'object' && error !== null && 'message' in error ? error.message : error;
  return typeof message === 'string' && message.trim() ? message : fallback;
}

/** 核心工具已限定读取范围，正文中的示例路径和代码需要原样保留。 */
export function isToolBodyKey(key: string): boolean {
  return key === 'markdown' || key === 'source' || key === 'documentText';
}

/** 只从已校验的核心回执取对象身份，不能按字段名放行插件或画面参数中的路径。 */
export function outlineReferenceFolder(output: unknown) {
  if (!output || typeof output !== 'object' || !('outline' in output)) return;
  const { outline } = output;
  if (outline && typeof outline === 'object' && 'referenceFolder' in outline) {
    return outline.referenceFolder;
  }
}

function addObjectArray(targets: Set<object>, value: unknown): void {
  if (!Array.isArray(value)) return;
  for (const item of value) {
    if (item && typeof item === 'object') targets.add(item);
  }
}

function addInspectWorkPathTargets(targets: Set<object>, output: object): void {
  const reference = outlineReferenceFolder(output);
  if (reference && typeof reference === 'object') targets.add(reference);
  const outline = 'outline' in output ? output.outline : undefined;
  if (!outline || typeof outline !== 'object' || !('inventory' in outline)) return;
  const { inventory } = outline;
  if (!inventory || typeof inventory !== 'object') return;
  if ('assets' in inventory) addObjectArray(targets, inventory.assets);
  if ('authorizedFolders' in inventory) addObjectArray(targets, inventory.authorizedFolders);
}

/**
 * 为本机外接 ACP 工具桥收集允许原样透传 `path` / `localPath` 的核心回执对象身份。
 * 仅覆盖经宿主核验的 `inspect_work` 与 `inspect_media` 输出对象，第三方插件与任意嵌套对象一律不放行。
 */
export function allowedAcpLocalPathObjects(toolName: string, output: unknown): ReadonlySet<object> {
  const targets = new Set<object>();
  if (!output || typeof output !== 'object') return targets;
  if (toolName === 'inspect_work') {
    addInspectWorkPathTargets(targets, output);
    return targets;
  }
  if (toolName === 'inspect_media') {
    targets.add(output);
    if ('items' in output) addObjectArray(targets, output.items);
    if ('matches' in output) addObjectArray(targets, output.matches);
  }
  return targets;
}

/** 透传业务错误，隐藏系统路径。主进程与 stdio 参数校验共用同一出口。 */
export function publicToolError(error: unknown): string {
  const message = extractToolErrorMessage(error);
  return localPath.test(message) ? '工具调用失败，请检查本地文件和服务配置' : message;
}

/** 成功回执也可能带局部失败、插件字段和出处说明。二进制图像不参与路径判断。 */
export function publicToolField(key: string, value: unknown): unknown {
  if (typeof value !== 'string' || key === 'data' || isToolBodyKey(key)) return value;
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
