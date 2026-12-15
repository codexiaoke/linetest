import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  rmSync,
} from 'node:fs';
import type { AssetRecord } from '@linetest/contracts';
import { workPath } from '../../infra/acp-policy.js';
import { fileDigest } from '../media/index.js';
import { captureEventsForPath } from './capture-events.js';
import type { CaptureRunner } from './mac-capture-runner.js';

async function withDeadline<T>(operation: Promise<T>, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), 15_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function readMp4Box(file: number, header: Buffer, offset: number, fileSize: number) {
  if (readSync(file, header, 0, 8, offset) !== 8) throw new Error('MP4 文件头不完整');
  let size = header.readUInt32BE(0);
  const type = header.toString('ascii', 4, 8);
  let base = 8;
  if (size === 1) {
    if (readSync(file, header, 8, 8, offset + 8) !== 8) throw new Error('MP4 扩展头不完整');
    size = Number(header.readBigUInt64BE(8));
    base = 16;
  } else if (size === 0) {
    size = fileSize - offset;
  }
  if (size < base || size > fileSize - offset) throw new Error('MP4 数据不完整');
  return { type, size, hasPayload: size > base };
}

// 检查顶层 MP4 box 的实际文件边界与封装结束标记。跳过媒体负载，长视频也不必整体读入内存。
function validateMovie(path: string) {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('录制原片必须是独立普通文件');
    const boxes = new Set<string>();
    const header = Buffer.alloc(16);
    for (let offset = 0; offset < stat.size;) {
      const box = readMp4Box(file, header, offset, stat.size);
      if (box.hasPayload) boxes.add(box.type);
      offset += box.size;
    }
    if (!['ftyp', 'moov', 'mdat'].every((type) => boxes.has(type)))
      throw new Error('MP4 尚未完成封装');
  } finally {
    closeSync(file);
  }
}

/** 每次开录使用独立文件名。只有子进程已关闭并且原片及旁车完整时才允许入库。 */
export function launchRecording(runner: CaptureRunner, dir: string, windowId: number) {
  mkdirSync(workPath(dir, 'assets/captures'), { recursive: true });
  const stem = 'assets/captures/cap-' + randomUUID().replaceAll('-', '').slice(0, 16);
  const movie = stem + '.mp4',
    events = stem + '.events.json';
  const target = { windowId, output: workPath(dir, movie), events: workPath(dir, events) };
  if ([target.output, target.events, workPath(dir, events + '.tmp')].some(existsSync))
    throw new Error('录制文件名冲突，请重试');
  const child = runner.start(target);
  return {
    movie,
    process: child,
    waitForFirstFrame(ended: Promise<never>) {
      return withDeadline(Promise.race([child.ready, ended]), '等待录制首帧超时');
    },
    async finish() {
      child.stop();
      await withDeadline(child.finished, '等待录制文件完成超时');
      const path = workPath(dir, movie);
      validateMovie(path);
      const events = await captureEventsForPath(dir, movie, {
        required: true,
      });
      const durationTicks = events.durationTicks;
      if (
        !durationTicks ||
        events.clicks.some((c) => c.tick >= durationTicks) ||
        events.idleSpans.some((span) => span.endTick > durationTicks)
      )
        throw new Error('录制时长或事件区间无效');
      return {
        events,
        asset: {
          id: randomUUID(),
          kind: 'video',
          location: { kind: 'archived', path: movie },
          sha256: await fileDigest(path),
          licenseStatus: 'owned',
          durationTicks,
        } satisfies AssetRecord,
      };
    },
    async discard() {
      child.kill();
      await child.finished.catch(() => {});
      for (const name of [movie, events, events + '.tmp'])
        rmSync(workPath(dir, name), { force: true });
    },
  };
}
