import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  linkSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

/** 临时文件与目标同卷；刷新内容并关闭句柄后，rename 是唯一的提交点。 */
export function writeFileAtomic(
  filePath: string,
  content: string | Uint8Array,
  options: { mode?: number; beforeRename?: () => void } = {},
): void {
  commitFile(filePath, content, options.mode ?? 0o600, (source, target) => {
    options.beforeRename?.();
    renameSync(source, target);
  });
}
/** 首次创建时独占目标名，可并发重试且不会覆盖既有清单或待审文件。 */
export function createFileAtomic(filePath: string, content: string | Uint8Array) {
  commitFile(filePath, content, 0o600, linkSync);
}
function commitFile(
  filePath: string,
  content: string | Uint8Array,
  mode: number,
  publish: (source: string, target: string) => void,
) {
  const temp = join(dirname(filePath), '.linetest-' + randomUUID() + '.tmp');
  const fd = openSync(temp, 'wx', mode);
  try {
    try {
      writeFileSync(fd, content);
      fchmodSync(fd, mode);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    publish(temp, filePath);
  } finally {
    rmSync(temp, { force: true });
  }
}
