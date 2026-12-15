import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = dirname(fileURLToPath(import.meta.url));

/**
 * 解析 `apps/desktop` 根目录，兼容源码直跑（`src/main/...`）与打包产物（`out/main/index.js`）。
 * 纯路径运算不触碰文件系统，避免受单元测试 `node:fs` 替身影响。
 */
export function desktopPackageRoot(): string {
  const marker = `${sep}src${sep}main`;
  const idx = currentDir.lastIndexOf(marker);
  if (idx !== -1) return currentDir.slice(0, idx);
  return resolve(currentDir, '../..');
}

/** 解析仓库根目录（开发与源码测试态使用）。 */
export function repoRoot(): string {
  return resolve(desktopPackageRoot(), '../..');
}
