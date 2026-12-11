/**
 * 判断当前渲染进程是否运行在 macOS 上（用于在 Windows/Linux 上如实降级仅 macOS 可用的能力）。
 * 依赖浏览器/Electron 与 Node 24 均提供的 `navigator.userAgent` / `navigator.platform`。
 */
export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Macintosh|MacIntel/i.test(`${navigator.userAgent ?? ''} ${navigator.platform ?? ''}`);
}
