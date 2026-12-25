const absolute = /^(?:\/|[a-z]:[\\/]|\\\\|~[\\/]|\.{1,2}[\\/])/i;
const scheme = /^[a-z][\w+.-]*:/i;
const fileName = /\.[\p{L}\d]{1,12}(?::\d+(?:-\d+)?)?$/u;

/** 文件地址只用于匹配已登记素材和复制。保留盘符、空格和非 ASCII 文件名。 */
export function localPath(value: string): string | undefined {
  if (!value || /[\r\n\0]/.test(value)) return;
  const file = /^file:\/\/\//i.test(value);
  if (!file && !absolute.test(value) && (scheme.test(value) || !fileName.test(value))) return;
  const path = file ? value.slice(7).replace(/^\/(?=[a-z]:\/)/i, '') : value;
  try {
    const decoded = decodeURIComponent(path);
    return /[\r\n\0]/.test(decoded) ? undefined : decoded;
  } catch {
    return path;
  }
}

// 裸路径没有 Markdown 边界。带空格时只扩展到第一个完整文件名，不吞后面的叙述。
const bare =
  /^(?:file:\/\/\/|[a-z]:[\\/]|~?\/|\.{1,2}\/|\\\\)[^\n\r\t<>"`|，。；！？、（）《》「」【】]+/i;
export function barePath(text: string): string | undefined {
  const candidate = text.match(bare)?.[0];
  if (!candidate) return;
  const withExtension = candidate.match(/^.+?\.[a-z\d]{1,10}(?::\d+(?:-\d+)?)?(?=\s|[),;\]]|$)/i);
  const path = withExtension?.[0] ?? candidate.split(/\s/)[0]?.replace(/[.,;:)\]]+$/, '');
  return path && path.length > 1 ? path : undefined;
}

/** Markdown 的尖括号可包住含括号、空格的目标，末尾独立的引号是标题。 */
export function linkDestination(raw: string) {
  const address = raw
    .trim()
    .replace(/\s+(?:"[^"]*"|'[^']*')$/, '')
    .trim();
  return address.replace(/^<(.+)>$/, '$1').replace(/\\([()])/g, '$1');
}
