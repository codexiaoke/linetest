import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { createInterface } from 'node:readline';
import type { NarrationWord } from '@linetest/contracts';
import { parseArgsString } from '../../../infra/arg-parser.js';
import { extractToolPayload, parseTimedWords } from './mcp-speech-payload.js';

export { parseArgsString };

/** 本地 stdio MCP 语音合成配置。 */
export interface McpSpeechConfig {
  readonly command: string;
  readonly args: readonly string[];
  readonly toolName: string;
  /** 本地识别在取消或超时时直接回收模型进程，配音继续使用现有取消通知。 */
  readonly purpose?: 'recognition';
  readonly voice?: string | undefined;
  readonly processing?: string | undefined;
  readonly language?: string | undefined;
  readonly seed?: number | undefined;
  /** 仅扩展的配音工具接受这些参数，未配置时不发送。 */
  readonly instruct?: string | undefined;
  readonly speaker?: string | undefined;
  readonly mode?: string | undefined;
  readonly referenceAudio?: string | undefined;
  readonly referenceText?: string | undefined;
}

/** 语音合成结果：完整 WAV 字节与可选时间轴词段。 */
export interface McpSpeechResult {
  readonly wav: Uint8Array;
  readonly words: NarrationWord[];
}

interface PendingRpc {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: Error) => void;
  readonly id: number;
}

function mcpAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error && signal.reason.name === 'TimeoutError') {
    return signal.reason;
  }
  return new Error('语音合成已取消');
}

/** 只发送白名单中有值的参数，兼容严格校验签名的 generate_voiceover。 */
function voiceArguments(config: McpSpeechConfig, text: string, outputPath: string) {
  const args: Record<string, unknown> = { text, output_path: outputPath, subtitles: false };
  const fields = {
    voice: config.voice,
    processing: config.processing,
    language: config.language,
    instruct: config.instruct,
    speaker: config.speaker,
    mode: config.mode,
    reference_audio: config.referenceAudio,
    reference_text: config.referenceText,
  };
  for (const [name, value] of Object.entries(fields)) {
    if (value?.trim()) args[name] = value.trim();
  }
  if (config.seed !== undefined) args.seed = config.seed;
  return args;
}

/** 工具可以重命名输出，但不得让宿主跟随越界链接或读取本句临时目录外的文件。 */
function readOutputWav(outputPath: string, audioPath: unknown) {
  const path = typeof audioPath === 'string' ? audioPath.trim() : '';
  const target = path && existsSync(path) ? path : outputPath;
  if (!existsSync(target)) throw new Error('本地 MCP 语音工具未产出 WAV 文件');
  const resolved = realpathSync.native(target);
  if (!resolved.startsWith(dirname(outputPath) + sep))
    throw new Error('本地 MCP 语音文件超出输出目录');
  const fd = openSync(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('本地 MCP 语音文件无效');
    return new Uint8Array(readFileSync(fd));
  } finally {
    closeSync(fd);
  }
}

/** 握手和工具调用共用串行队列，同一进程至多有一条在途 RPC。 */
export class McpSpeechClient {
  private child: ChildProcessWithoutNullStreams | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private nextId = 1;
  private pending: PendingRpc | undefined;
  private disposed = false;

  constructor(private readonly config: McpSpeechConfig) {}

  /** 进程退出后由下次业务调用重连，空闲回收不能为卸载而冷启动。 */
  get connected() {
    const child = this.child;
    return Boolean(child?.stdin.writable && !child.killed && child.exitCode === null);
  }

  /** 旧服务没有状态工具时，仍可正常合成。 */
  async voiceStatus(signal?: AbortSignal): Promise<Record<string, unknown> | null> {
    const status = await this.callTool('voice_status', {}, signal, 5_000).catch(() => null);
    return status && Object.keys(status).length ? status : null;
  }

  /** 只认服务端明确确认的内存释放，已卸载、工具缺失和调用失败均返回 false。 */
  async unloadModel(signal?: AbortSignal): Promise<boolean> {
    const result = await this.callTool('unload_voice_model', {}, signal, 5_000).catch(() => null);
    return result?.unloaded === true;
  }

  /** 串行执行指定 MCP 工具，默认超时 5 分钟以覆盖本地大模型冷启动与推理。 */
  async callTool(
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs = 300_000,
  ) {
    return extractToolPayload(await this.callToolRaw(toolName, args, signal, timeoutMs));
  }

  /** 返回原始 MCP 响应，由识别协议解析结构化内容、文本 JSON 和服务错误。 */
  callToolRaw(
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs = 300_000,
  ) {
    return this.enqueue('tools/call', { name: toolName, arguments: args }, signal, timeoutMs);
  }

  /** 连接测试与识别共用握手和串行队列，列举工具不会触发推理。 */
  listTools(signal: AbortSignal, timeoutMs = 30_000, cursor?: string) {
    return this.enqueue('tools/list', cursor ? { cursor } : {}, signal, timeoutMs);
  }

  private abortRecognitionOnFailure(
    deadline: AbortSignal | undefined,
    active: AbortSignal | undefined,
    error: unknown,
  ): void {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    if (this.config.purpose !== 'recognition' || (!active?.aborted && !timedOut)) return;
    this.teardown(new Error('识别调用中止'));
    if (deadline?.aborted) {
      throw Object.assign(new Error('本地 MCP 识别调用超时'), { name: 'TimeoutError' });
    }
  }

  private async runQueuedCall(
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    timeoutMs: number,
  ): Promise<unknown> {
    if (this.disposed) throw new Error('本地 MCP 语音客户端已关闭');
    if (signal?.aborted) throw this.abortError(signal);
    const recognition = this.config.purpose === 'recognition';
    // 识别预算包含冷启动握手。只有实际占用进程的请求才可以回收它。
    const deadline = recognition ? AbortSignal.timeout(timeoutMs) : undefined;
    const active = signal && deadline ? AbortSignal.any([signal, deadline]) : (deadline ?? signal);
    try {
      await this.ensureConnected(active, recognition ? timeoutMs : 30_000);
      if (active?.aborted) throw this.abortError(active);
      return await this.request(method, params, active, timeoutMs);
    } catch (error) {
      this.abortRecognitionOnFailure(deadline, active, error);
      throw error;
    }
  }

  private enqueue(
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    timeoutMs: number,
  ) {
    if (signal?.aborted) return Promise.reject(this.abortError(signal));
    const task = this.queue.then(() => this.runQueuedCall(method, params, signal, timeoutMs));
    this.queue = task.then(
      () => undefined,
      () => undefined,
    );
    if (!signal) return task;
    // 排队期间取消也应立即释放该调用的临时 WAV，无需等待前一个服务请求结束。
    return new Promise<unknown>((resolve, reject) => {
      const cancel = () => reject(this.abortError(signal));
      signal.addEventListener('abort', cancel, { once: true });
      void task.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
    });
  }

  /** 逐句读取发声参数，避免共享进程沿用首句的声线、语气或参考音频。 */
  async synthesize(
    text: string,
    signal?: AbortSignal,
    config = this.config,
  ): Promise<McpSpeechResult> {
    if (signal?.aborted) throw mcpAbortError(signal);
    const tempDir = mkdtempSync(join(realpathSync.native(tmpdir()), 'linetest-mcp-tts-'));
    const outputPath = join(tempDir, 'speech.wav');
    try {
      const args = voiceArguments(config, text, outputPath);
      const payload = await this.callTool(this.config.toolName, args, signal);
      if (signal?.aborted) throw mcpAbortError(signal);
      const wav = readOutputWav(outputPath, payload.audio_path);
      if (signal?.aborted) throw mcpAbortError(signal);
      // 关闭 SRT 后服务端仍返回空的 subtitle_cues，此时使用真实句段时间。
      const cues = payload.subtitle_cues;
      const words = parseTimedWords(
        Array.isArray(cues) && !cues.length ? { sentences: payload.sentences } : payload,
      );
      return { wav, words };
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }

  /** 终止底层 MCP 子进程并拒绝全部在途请求。 */
  dispose() {
    this.disposed = true;
    this.teardown(new Error('本地 MCP 语音客户端已关闭'));
  }

  private abortError(signal?: AbortSignal): Error {
    if (this.config.purpose === 'recognition' && signal?.reason?.name !== 'TimeoutError')
      return new Error('语音识别已取消');
    return mcpAbortError(signal);
  }

  private async ensureConnected(signal: AbortSignal | undefined, timeoutMs: number) {
    if (this.connected) return;
    signal?.throwIfAborted();
    this.spawnChild();
    try {
      await this.request(
        'initialize',
        {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'linetest', version: '0.1.0' },
        },
        signal,
        timeoutMs,
      );
      this.notify('notifications/initialized', {});
    } catch (cause) {
      this.teardown(new Error('本地 MCP 语音服务握手失败'));
      throw cause;
    }
  }

  private spawnChild() {
    this.teardown(new Error('重启本地 MCP 语音进程'));
    const child = spawn(this.config.command, [...this.config.args], { windowsHide: true });
    this.child = child;
    // 不保留可能包含凭据的 stderr。旧进程迟到的事件不能关闭新连接。
    child.stderr.resume();
    const close = () => {
      if (this.child === child) this.teardown(new Error('本地 MCP 语音进程已退出'));
    };
    child.on('error', () => {
      if (this.child === child) this.teardown(new Error('无法启动本地 MCP 语音服务'));
    });
    child.on('close', close);
    child.stdin.on('error', close);
    const lines = createInterface({ input: child.stdout });
    lines.on('error', close);
    lines.on('line', (line) => {
      if (this.child === child) this.onResponse(line);
    });
  }

  private onResponse(line: string) {
    const entry = this.pending;
    if (!entry) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (msg?.id !== entry.id) return;
    if (msg.error) entry.reject(new Error('本地 MCP JSON-RPC 调用失败'));
    else entry.resolve(msg.result);
  }

  private notify(method: string, params: Record<string, unknown>) {
    if (!this.child?.stdin.writable) return;
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  private request(
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    timeoutMs: number,
  ): Promise<unknown> {
    const child = this.child;
    if (!child?.stdin.writable) return Promise.reject(new Error('本地 MCP 语音进程未连接'));
    if (signal?.aborted) return Promise.reject(this.abortError(signal));
    const id = this.nextId++;
    const cancel = (error: Error) => {
      if (this.pending?.id !== id) return;
      this.notify('notifications/cancelled', { requestId: id, reason: error.message });
      this.pending.reject(error);
    };
    const onAbort = () => cancel(this.abortError(signal));
    const timer = setTimeout(() => {
      const message = `本地 MCP 调用超时（${Math.round(timeoutMs / 1000)}s）：${method}`;
      cancel(Object.assign(new Error(message), { name: 'TimeoutError' }));
    }, timeoutMs);
    return new Promise<unknown>((resolve, reject) => {
      this.pending = { id, resolve, reject };
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    }).finally(() => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      this.pending = undefined;
    });
  }

  private teardown(reason: Error) {
    this.pending?.reject(reason);
    const child = this.child;
    this.child = undefined;
    if (!child) return;
    child.stdin.end();
    if (child.exitCode === null && !child.killed) {
      child.kill(this.config.purpose === 'recognition' ? 'SIGKILL' : 'SIGTERM');
    }
  }
}
