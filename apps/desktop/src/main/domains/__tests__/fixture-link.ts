import { statSync, symlinkSync } from 'node:fs';
import { dirname } from 'node:path';

/** Windows 普通用户不能创建符号链接。目录用真实联接点，文件拒绝测试指向其父目录，
 * 都必须能被 lstat 检出。需要穿透读取文件的场景应在父目录建联接点。 */
export function fixtureLink(target: string, link: string, type?: 'dir' | 'junction') {
  // 支持原生符号链接的 Windows 环境也应覆盖完整的文件链接语义。
  try {
    return symlinkSync(target, link, type);
  } catch (error) {
    if (
      process.platform !== 'win32' ||
      !(error instanceof Error) ||
      !('code' in error) ||
      error.code !== 'EPERM'
    )
      throw error;
  }
  const file = statSync(target, { throwIfNoEntry: false })?.isFile();
  symlinkSync(file ? dirname(target) : target, link, 'junction');
}
