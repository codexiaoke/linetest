import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { canonicalPath } from '../../../infra/acp-policy.js';

/** 宿主指定的根允许系统路径别名（如 macOS 的 /var），但根目录本身不能是链接。 */
export function templateRoot(directory: string) {
  if (directory.split(/[\\/]/).includes('..')) throw new Error('模板根目录不允许穿越');
  const root = join(canonicalPath(dirname(directory)), basename(directory));
  const stat = lstatSync(root, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error('模板根目录不安全');
  return root;
}

/** 仅接收从可信根和已校验的单段名称拼出的路径。目录链与末端均不允许链接或特殊文件。 */
export function readTemplateFile(path: string, limit: number): Buffer {
  const entry = lstatSync(path, { bigint: true });
  if (!entry.isFile() || entry.nlink !== 1n || entry.size > limit || canonicalPath(path) !== path)
    throw new Error('模板文件不安全或过大');
  const fd = openSync(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    // 复核打开的文件身份并限制实际读取量，避免检查后被替换或追加内容。
    const stat = fstatSync(fd, { bigint: true });
    if (
      !stat.isFile() ||
      stat.nlink !== 1n ||
      stat.dev !== entry.dev ||
      stat.ino !== entry.ino ||
      stat.size !== entry.size ||
      canonicalPath(path) !== path
    )
      throw new Error('模板文件已变化');
    const size = Number(stat.size);
    const bytes = Buffer.alloc(size + 1);
    if (readSync(fd, bytes) !== size) throw new Error('模板文件长度已变化');
    return bytes.subarray(0, size);
  } finally {
    closeSync(fd);
  }
}
