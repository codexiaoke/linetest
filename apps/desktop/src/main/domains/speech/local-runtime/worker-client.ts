import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { resolveSpeechRuntimeBinary } from './runtime-paths.js';
import {
  replies,
  type AsrSettings,
  type TtsSettings,
  type TranscribeRequest,
  type SynthesizeRequest,
} from './protocol.js';

/** shutdown 是宿主生命周期，单次请求取消仅回收当前工作器。 */
export interface LocalSpeechWorkerOptions {
  runtimeDir?: string;
  binaryPath?: string;
  idleTimeoutMs?: number;
  requestTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  shutdown?: AbortSignal;
}

const envelope = z.object({ id: z.string(), ok: z.boolean() });
const aborted = () => new DOMException('本地语音请求已中止', 'AbortError');
const unavailable = () => new Error('本地语音工作器不可用');

interface Session {
  child: ChildProcessWithoutNullStreams;
  closed: Promise<void>;
  reply?: (line: string) => void;
  fail?: (error: Error) => void;
}

/** 一条 JSON 行对应一个在途请求。进程事件归属于原会话，迟到的 close 不能清空新连接。 */
export class LocalSpeechWorkerClient {
  private session: Session | undefined;
  private idle: NodeJS.Timeout | undefined;
  private closing: Promise<void> = Promise.resolve();
  private disposed = false;
  private nextId = 0;
  private readonly queue = new Set<() => void>();
  private running = false;
  private readonly shutdown = () => void this.dispose();

  constructor(private readonly options: LocalSpeechWorkerOptions = {}) {
    if (options.shutdown?.aborted) this.disposed = true;
    else options.shutdown?.addEventListener('abort', this.shutdown, { once: true });
  }

  /** 查询工作器中的模型缓存键，不返回磁盘位置。 */
  ping(signal?: AbortSignal) {
    return this.request({ op: 'ping' }, replies.ping, signal);
  }

  /** 预加载识别器，实际模型复用由原生参数指纹决定。 */
  loadAsr(settings: AsrSettings, signal?: AbortSignal) {
    return this.request({ ...settings, op: 'load_asr' }, replies.empty, signal);
  }

  /** 推理时优先随请求传入模型，以便进程重启后自动恢复。 */
  transcribe(input: TranscribeRequest, signal?: AbortSignal) {
    return this.request({ ...input, op: 'transcribe' }, replies.transcribe, signal);
  }

  /** 预加载配音模型并返回原生采样率和音色数量。 */
  loadTts(settings: TtsSettings, signal?: AbortSignal) {
    return this.request({ ...settings, op: 'load_tts' }, replies.loadTts, signal);
  }

  /** 工作器仅写宿主提供的临时 WAV 路径。 */
  synthesize(input: SynthesizeRequest, signal?: AbortSignal) {
    return this.request({ ...input, op: 'synthesize' }, replies.synthesize, signal);
  }

  /** 模型库变更只需清空已有缓存，不能为删除文件而新启工作器。 */
  get runningSession() {
    return Boolean(this.session || this.running);
  }

  /** 显式释放模型，保留进程以供下一次加载。 */
  unload(kind: 'asr' | 'tts' | 'all' = 'all') {
    return this.request({ op: 'unload', kind }, replies.empty);
  }

  private open(): Session {
    if (this.session) return this.session;
    const binary = this.options.binaryPath ?? resolveSpeechRuntimeBinary(this.options.runtimeDir);
    if (!binary) throw unavailable();
    const child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const session: Session = {
      child,
      closed: new Promise<void>((resolve) => child.once('close', () => resolve())),
    };
    const failed = () => this.finish(session, unavailable());
    child.on('error', failed);
    child.on('close', failed);
    child.stdin.on('error', failed);
    child.stdout.on('error', failed);
    child.stderr.on('error', failed);
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('error', failed);
    lines.on('line', (line) => session.reply?.(line));
    this.session = session;
    return session;
  }

  private finish(session: Session, error: Error) {
    if (session !== this.session) return;
    this.session = undefined;
    session.fail?.(error);
    session.child.kill('SIGKILL');
    this.closing = session.closed;
  }

  private async exchange<T>(body: object, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
    await this.closing;
    if (this.disposed || signal?.aborted) throw aborted();
    const session = this.open();
    const id = String(++this.nextId);
    const cancel = () => this.finish(session, aborted());
    const timer = setTimeout(cancel, this.options.requestTimeoutMs ?? 300_000);
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      return await new Promise<T>((resolve, reject) => {
        session.fail = reject;
        session.reply = (line) => {
          try {
            const json: unknown = JSON.parse(line);
            const response = envelope.parse(json);
            if (response.id !== id) throw unavailable();
            if (response.ok) resolve(schema.parse(json));
            else reject(new Error('本地语音工作器执行失败，请检查模型和输入'));
          } catch {
            this.finish(session, new Error('本地语音工作器响应无效'));
          }
        };
        session.child.stdin.write(JSON.stringify({ ...body, id }) + '\n');
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      delete session.reply;
      delete session.fail;
    }
  }

  private request<T>(body: object, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
    if (this.disposed || signal?.aborted) return Promise.reject(aborted());
    clearTimeout(this.idle);
    return new Promise<T>((resolve, reject) => {
      // 排队中的取消不能杀死别人的推理，且不必等到队首才通知调用方。
      const cancel = () => {
        this.queue.delete(start);
        reject(aborted());
      };
      const start = () => {
        signal?.removeEventListener('abort', cancel);
        if (this.disposed) return cancel();
        this.running = true;
        void this.exchange(body, schema, signal)
          .then(resolve, reject)
          .finally(() => {
            this.running = false;
            this.advance();
          });
      };
      signal?.addEventListener('abort', cancel, { once: true });
      this.queue.add(start);
      this.advance();
    });
  }

  private advance() {
    if (this.disposed || this.running) return;
    const next = this.queue.values().next().value;
    if (next) {
      this.queue.delete(next);
      next();
    } else if (this.session) {
      this.idle = setTimeout(() => this.closeSession(), this.options.idleTimeoutMs ?? 300_000);
      this.idle.unref();
    }
  }

  private closeSession() {
    clearTimeout(this.idle);
    const session = this.session;
    if (!session) return;
    this.session = undefined;
    session.fail?.(aborted());
    // 原生工作器逐行串行执行。EOF 也能释放句柄，超时强杀覆盖卡在原生推理中的情况。
    const timeout = setTimeout(
      () => session.child.kill('SIGKILL'),
      this.options.shutdownTimeoutMs ?? 1500,
    );
    this.closing = session.closed.finally(() => clearTimeout(timeout));
    session.child.stdin.end('{"id":"idle","op":"unload"}\n{"id":"exit","op":"shutdown"}\n');
  }

  /** 永久关闭并等待操作系统回收子进程，重复调用共享同一次清理。 */
  dispose(): Promise<void> {
    this.disposed = true;
    this.options.shutdown?.removeEventListener('abort', this.shutdown);
    for (const cancel of this.queue) cancel();
    this.closeSession();
    return this.closing;
  }
}
