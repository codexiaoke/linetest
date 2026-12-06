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
import type { AssetRecord, CaptureState } from '@linetest/contracts';
import { workPath } from './acp-policy.js';
import { fileDigest } from './asset-ingest.js';
import { captureEventsForPath } from './capture-events.js';
import { insertCapture } from './capture-edit.js';
import type { CaptureRunner, CaptureProcess } from './mac-capture-runner.js';
import type { WorkEditor } from './work-editor.js';

interface Recording {
  process: CaptureProcess;
  movie: string;
  events: string;
  windowId: number;
  title: string;
  insertAtTick: number | undefined;
  phase: 'starting' | 'recording' | 'stopping' | 'discarding';
  startedAtMs: number;
  disposal?: Promise<void>;
}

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

// 检查顶层 MP4 box 的实际文件边界与封装结束标记。跳过媒体负载，长视频也不必整体读入内存。
function validateMovie(path: string) {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('录制原片必须是独立普通文件');
    const boxes = new Set<string>();
    const header = Buffer.alloc(16);
    for (let offset = 0; offset < stat.size;) {
      if (readSync(file, header, 0, 8, offset) !== 8) throw new Error('MP4 文件头不完整');
      let size = header.readUInt32BE(0);
      const type = header.toString('ascii', 4, 8);
      let base = 8;
      if (size === 1) {
        if (readSync(file, header, 8, 8, offset + 8) !== 8) throw new Error('MP4 扩展头不完整');
        size = Number(header.readBigUInt64BE(8));
        base = 16;
      } else if (size === 0) size = stat.size - offset;
      if (size < base || size > stat.size - offset) throw new Error('MP4 数据不完整');
      if (size > base) boxes.add(type);
      offset += size;
    }
    if (!['ftyp', 'moov', 'mdat'].every((type) => boxes.has(type)))
      throw new Error('MP4 尚未完成封装');
  } finally {
    closeSync(file);
  }
}

/** 每个打开的作品独占一个录制宿主；首帧和停止各限时 15 秒。回收须等子进程关闭后才删文件。 */
export class MacCaptureHost {
  private current: Recording | undefined;
  private failure: Error | undefined;
  constructor(
    private readonly editor: WorkEditor,
    private readonly runner: CaptureRunner,
    private readonly changed: () => void,
  ) {}

  get state(): CaptureState {
    const recording = this.current;
    if (!recording || recording.phase === 'starting' || recording.phase === 'discarding')
      return { status: 'idle' };
    return {
      status: 'recording',
      windowId: recording.windowId,
      windowTitle: recording.title,
      startedAtMs: recording.startedAtMs,
    };
  }
  async start(windowId: number, title: string, insertAtTick?: number) {
    if (this.current) throw new Error('已有录制正在进行');
    const dir = this.editor.repo.directory;
    mkdirSync(workPath(dir, 'assets/captures'), { recursive: true });
    const stem = 'assets/captures/cap-' + randomUUID().replaceAll('-', '').slice(0, 16);
    const movie = stem + '.mp4',
      events = stem + '.events.json';
    const target = { windowId, output: workPath(dir, movie), events: workPath(dir, events) };
    if ([target.output, target.events, workPath(dir, events + '.tmp')].some(existsSync))
      throw new Error('录制文件名冲突，请重试');
    const child = this.runner.start(target);
    const recording: Recording = {
      process: child,
      movie,
      events,
      windowId,
      title,
      insertAtTick,
      phase: 'starting',
      startedAtMs: 0,
    };
    this.current = recording;
    this.failure = undefined;
    const earlyExit = () => {
      throw new Error('录制工具提前退出');
    };
    const ended = child.finished.then(earlyExit);
    void ended
      .catch(async (error: Error) => {
        if (recording.phase !== 'starting' && recording.phase !== 'recording') return;
        this.failure = error;
        await this.discard(recording);
      })
      .catch((error) => console.error('清理意外中断的录制失败', error));
    try {
      await withDeadline(Promise.race([child.ready, ended]), '等待录制首帧超时');
      if (recording.phase !== 'starting') throw this.failure ?? new Error('录制已取消');
      recording.phase = 'recording';
      recording.startedAtMs = Date.now();
      this.changed();
    } catch (error) {
      await this.discard(recording);
      throw error;
    }
  }

  async stop(autoCursor: boolean, autoZoom: boolean) {
    const recording = this.current;
    if (!recording || recording.phase !== 'recording')
      throw this.failure ?? new Error('当前没有可停止的录制');
    recording.phase = 'stopping';
    const repo = this.editor.repo;
    try {
      recording.process.stop();
      await withDeadline(recording.process.finished, '等待录制文件完成超时');
      const path = workPath(repo.directory, recording.movie);
      validateMovie(path);
      const events = await captureEventsForPath(repo.directory, recording.movie, {
        required: true,
      });
      const durationTicks = events.durationTicks;
      if (
        !durationTicks ||
        events.clicks.some((c) => c.tick >= durationTicks) ||
        events.idleSpans.some((span) => span.endTick > durationTicks)
      )
        throw new Error('录制时长或事件区间无效');
      const asset: AssetRecord = {
        id: randomUUID(),
        kind: 'video',
        location: { kind: 'archived', path: recording.movie },
        sha256: await fileDigest(path),
        licenseStatus: 'owned',
        durationTicks,
      };
      // 停止、关闭作品或取消可在指纹读取期间交错；过期结果不得写回旧作品。
      if (this.current !== recording || recording.disposal) throw new Error('录制已取消');
      this.current = undefined;
      insertCapture(
        this.editor,
        asset,
        events,
        recording.title,
        recording.insertAtTick,
        autoCursor,
        autoZoom,
      );
    } catch (error) {
      // 清单原子替换可能已成功而索引修复仍需重开；这时原片已属于作品，必须保留。
      if (
        !repo.work.assets.some(
          (a) => a.location.kind === 'archived' && a.location.path === recording.movie,
        )
      )
        await this.discard(recording);
      else this.changed();
      throw error;
    }
  }

  private discard(recording: Recording): Promise<void> {
    if (recording.disposal) return recording.disposal;
    recording.phase = 'discarding';
    recording.disposal = (async () => {
      recording.process.kill();
      try {
        await recording.process.finished.catch(() => {});
        for (const name of [recording.movie, recording.events, recording.events + '.tmp'])
          rmSync(workPath(this.editor.repo.directory, name), { force: true });
      } finally {
        if (this.current === recording) this.current = undefined;
        this.changed();
      }
    })();
    return recording.disposal;
  }
  /** 可重复取消，启动中或正在收尾的录制也归本作品回收。 */
  async cancel() {
    if (this.current) await this.discard(this.current);
  }
}
