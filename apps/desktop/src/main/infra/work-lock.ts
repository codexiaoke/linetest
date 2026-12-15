import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { z } from 'zod';
import { createFileAtomic } from './atomic-fs.js';
import { workPath } from './acp-policy.js';

const ownerSchema = z.object({
  pid: z.int().positive().max(0x7fffffff),
});

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error) {
      if (error.code === 'ESRCH') return false;
      if (error.code === 'EPERM') return true;
    }
    throw error;
  }
}
/** 调用方持有索引的短写事务，串行化跨进程的验旧锁、移除和独占创建。 */
export function acquireWorkLock(directory: string) {
  const path = workPath(directory, '.linetest/work.lock');
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isFile()) throw new Error('作品写锁不是普通文件');
    const owner = ownerSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
    if (isAlive(owner.pid)) throw new Error('作品已被其他窗口或进程打开，请先关闭作品');
    unlinkSync(path);
  }
  const token = JSON.stringify({ pid: process.pid, instanceId: randomUUID() });
  createFileAtomic(path, token);
  const owns = () =>
    lstatSync(path, { throwIfNoEntry: false })?.isFile() &&
    readFileSync(workPath(directory, '.linetest/work.lock'), 'utf8') === token;
  return {
    assertOwned() {
      if (!owns()) throw new Error('作品写锁已变化，请重新打开作品');
    },
    release() {
      if (owns()) unlinkSync(path);
    },
  };
}
