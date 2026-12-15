import type { CaptureState, DesktopRequestSchema } from '@linetest/contracts';
import type { z } from 'zod';
import { launchRecording } from './capture-recording.js';
import { insertCapture } from './capture-edit.js';
import type { CaptureRunner } from './mac-capture-runner.js';
import type { WorkEditorCommandPort } from '../../infra/editor-ports.js';

type StartRequest = Extract<z.output<typeof DesktopRequestSchema>, { type: 'start_capture' }>;
interface Take {
  request: StartRequest;
  state: CaptureState;
  focus: AbortController;
  timer?: NodeJS.Timeout;
  recording?: ReturnType<typeof launchRecording>;
  action?: 'stop' | 'retake' | 'cancel';
  disposal?: Promise<void>;
}

/** 每个作品独占当前镜次。重拍沿用开拍参数，只有完成入库才进入作品历史。 */
export class MacCaptureHost {
  private current: Take | undefined;
  failure: Error | undefined;
  lastClipId: string | undefined;
  constructor(
    private readonly editor: WorkEditorCommandPort,
    private readonly runner: CaptureRunner,
    private readonly changed: () => void,
  ) {}

  get state(): CaptureState {
    return this.current?.state ?? { status: 'idle' };
  }
  get insertAtTick() {
    return this.current?.request.insertAtTick;
  }
  async start(request: StartRequest) {
    if (this.current) throw new Error('已有录制正在进行');
    return this.begin(request, false);
  }

  private async begin(request: StartRequest, retaking: boolean) {
    const { windowId, windowTitle, pid, countdownSeconds, autoCursor, autoZoom } = request;
    // 关闭倒计时时直接等待首帧。重拍首帧尚未就绪时仍保留同一悬浮窗。
    const state: CaptureState =
      countdownSeconds || retaking
        ? {
            status: 'countdown',
            windowId,
            windowTitle,
            autoCursor,
            autoZoom,
            remainingSeconds: countdownSeconds,
          }
        : { status: 'idle' };
    const take: Take = { request, state, focus: new AbortController() };
    this.current = take;
    this.failure = undefined;
    const focus = this.runner.focusWindow(windowId, pid, take.focus.signal).catch((error) => {
      if (!take.focus.signal.aborted) console.warn('目标应用未能自动置前', error);
    });
    this.changed();
    const whenFocused = async () => {
      await focus;
      if (!take.focus.signal.aborted) await this.record(take);
    };
    if (countdownSeconds === 0) return whenFocused();

    take.timer = setInterval(() => {
      if (take.state.status !== 'countdown') return;
      take.state = { ...take.state, remainingSeconds: take.state.remainingSeconds - 1 };
      this.changed();
      if (take.state.remainingSeconds === 0) {
        clearInterval(take.timer);
        // 倒计时请求已经返回，异步录制错误由快照传回工作台。
        void whenFocused().catch(() => {});
      }
    }, 1000);
  }

  private async record(take: Take) {
    const { windowId, windowTitle, autoCursor, autoZoom } = take.request;
    try {
      const recording = launchRecording(this.runner, this.editor.repo.directory, windowId);
      take.recording = recording;
      const ended = recording.process.finished.then((): never => {
        throw new Error('录制工具提前退出');
      });
      // 首帧以后的异常退出也要自动还原工作台并保留诊断。
      void ended.catch((error) => {
        if (take.state.status === 'recording' && !take.action) {
          void this.fail(take, error).catch((cause) =>
            console.error('清理意外中断的录制失败', cause),
          );
        }
      });
      await recording.waitForFirstFrame(ended);
      if (take.focus.signal.aborted) throw new Error('录制已取消');
      take.state = {
        status: 'recording',
        windowId,
        windowTitle,
        autoCursor,
        autoZoom,
        startedAtMs: Date.now(),
      };
      this.changed();
    } catch (error) {
      await this.fail(take, error);
      throw error;
    }
  }

  private async fail(take: Take, error: unknown) {
    if (this.current !== take || take.disposal) return;
    this.failure = error instanceof Error ? error : new Error(String(error));
    await this.cancel();
  }
  private dispose(take: Take) {
    clearInterval(take.timer);
    take.focus.abort();
    take.disposal ??= take.recording?.discard() ?? Promise.resolve();
    return take.disposal;
  }
  private release(take: Take) {
    if (this.current !== take) return;
    this.current = undefined;
    this.changed();
  }
  /** 回收与重拍共享同一个清理操作；作品关闭或显式取消优先于等待中的重拍。 */
  async cancel() {
    const take = this.current;
    if (!take) return;
    take.action = 'cancel';
    try {
      await this.dispose(take);
    } finally {
      this.release(take);
    }
  }
  async retake() {
    const take = this.current;
    if (!take || take.action) throw new Error('当前没有可重拍的录制');
    take.action = 'retake';
    try {
      await this.dispose(take);
      if (this.current === take && take.action === 'retake') await this.begin(take.request, true);
    } finally {
      this.release(take);
    }
  }
  async stop(autoCursor?: boolean, autoZoom?: boolean) {
    const take = this.current;
    if (!take || take.action) throw this.failure ?? new Error('当前没有可停止的录制');
    // 首帧前结束没有可保存的媒体，与取消一样释放本镜。
    if (take.state.status === 'countdown') return this.cancel();
    if (!take.recording || take.state.status !== 'recording') throw new Error('录制尚未就绪');
    take.action = 'stop';
    const { request, recording } = take;
    const repo = this.editor.repo;
    try {
      const { events, asset } = await recording.finish();
      if (this.current !== take || take.disposal) throw new Error('录制已取消');
      this.lastClipId = insertCapture(this.editor, {
        asset,
        events,
        title: request.windowTitle,
        insertAtTick: request.insertAtTick,
        autoCursor: autoCursor ?? request.autoCursor,
        autoZoom: autoZoom ?? request.autoZoom,
      });
    } catch (error) {
      // 清单原子替换已成功而索引修复仍需重开时，原片已属于作品，必须保留。
      if (
        !repo.work.assets.some(
          (a) => a.location.kind === 'archived' && a.location.path === recording.movie,
        )
      )
        await this.fail(take, error);
      throw error;
    } finally {
      this.release(take);
    }
  }
}
