import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import type { ToolContext } from '../tool-context.js';

/** inspect_work 按片段只读正式作品的采用候选。局部修改必须读同一版，不能取末尾候选、试看卡或方案前卡的投影。 */
export function inspectedClip(ctx: ToolContext, clipId: string) {
  const rawClip = ctx.base.accepted.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  if (!rawClip)
    throw new Error(
      '片段不存在：' +
        clipId +
        '。请从 inspect_work 或修改卡 affectedClipIds 取实际片段 ID，勿传占位符。',
    );
  const activeTakeObj = rawClip.takes.find((t) => t.id === rawClip.activeTakeId);
  return { rawClip, activeTakeObj };
}

/** 逐级固定目录与文件身份。Linux 由父目录描述符寻址，macOS 由内核拒绝路径中任何一级软链接。 */
export function readSceneSource(directory: string, path: string) {
  const components = path.split('/');
  const maxBytes = 2 * 1024 * 1024;
  // Darwin 的 O_NOFOLLOW_ANY 来自 macOS SDK，覆盖末端检查且不能与 O_NOFOLLOW 同用。
  const noFollow = process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW;
  const flags = constants.O_RDONLY | noFollow | constants.O_NONBLOCK;
  const opened: { fd: number; full: string; directory: boolean }[] = [];
  const pathStat = (full: string) => {
    if (!lstatSync(full, { throwIfNoEntry: false }))
      throw new Error('自定义画面文件不存在：' + path);
    if (realpathSync.native(full) !== full) throw new Error('作品路径包含链接或越界');
    return lstatSync(full, { bigint: true });
  };
  const check = (fd: number, expected: ReturnType<typeof pathStat>, isDirectory: boolean) => {
    const actual = fstatSync(fd, { bigint: true });
    if (actual.dev !== expected.dev || actual.ino !== expected.ino)
      throw new Error('读取期间自定义画面路径已变化，请重试');
    if (isDirectory ? !actual.isDirectory() : !actual.isFile() || actual.nlink !== 1n)
      throw new Error('只能读取作品内的独立源码文件');
    if (!isDirectory && actual.size > BigInt(maxBytes)) throw new Error('自定义画面源码超过 2 MiB');
    return actual;
  };
  const open = (full: string, isDirectory: boolean, component?: string) => {
    const before = pathStat(full);
    const parent = opened.at(-1);
    const lookup =
      process.platform === 'linux' && parent && component
        ? `/proc/self/fd/${parent.fd}/${component}`
        : full;
    const fd = openSync(lookup, flags | (isDirectory ? constants.O_DIRECTORY : 0));
    opened.push({ fd, full, directory: isDirectory });
    check(fd, before, isDirectory);
    return fd;
  };
  const recheck = () => {
    for (const entry of opened) check(entry.fd, pathStat(entry.full), entry.directory);
  };
  try {
    open(directory, true);
    let full = directory;
    for (const component of components.slice(0, -1)) {
      full = join(full, component);
      open(full, true, component);
    }
    const name = basename(path);
    const file = join(full, name);
    const fd = open(file, false, name);
    recheck();
    const size = Number(check(fd, pathStat(file), false).size);
    const bytes = Buffer.alloc(size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    recheck();
    if (length !== size || fstatSync(fd).size !== size)
      throw new Error('读取期间源码大小已变化，请重试');
    return bytes.toString('utf8', 0, length);
  } finally {
    for (const { fd } of opened.reverse()) closeSync(fd);
  }
}
