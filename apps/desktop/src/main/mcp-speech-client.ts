import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TICKS_PER_SECOND, type NarrationWord } from '@linetest/contracts';

/** 本地 stdio MCP 语音合成配置。 */
export interface McpSpeechConfig {
  readonly command: string;
  readonly args: readonly string[];
  readonly toolName: string;
  readonly voice?: string | undefined;
  readonly processing?: string | undefined;
  readonly language?: string | undefined;
  readonly seed?: number | undefined;
}

/** 语音合成结果：完整 WAV 字节与可选时间轴词段。 */
export interface McpSpeechResult {
  readonly wav: Uint8Array;
  readonly words: NarrationWord[];
}

interface PendingRpc {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/** 将参数行拆分为 argv 数组，支持单双引号包裹含空格路径。 */
export function parseArgsString(raw: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | undefined;
  let escaping = false;
  for (const ch of raw) {
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = undefined;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        args.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current) args.push(current);
  return args;
}

function extractToolPayload(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') return {};
  const record = raw as Record<string, unknown>;
  if (record.isError === true) {
    const content = Array.isArray(record.content) ? record.content : [];
    const firstText = content.find(
      (item): item is { type: string; text: string } =>
        Boolean(item) &&
        typeof item === 'object' &&
        (item as { type?: unknown }).type === 'text' &&
        typeof (item as { text?: unknown }).text === 'string',
    );
    throw new Error(firstText?.text || '本地 MCP 语音工具返回错误');
  }
  if (record.structuredContent && typeof record.structuredContent === 'object') {
    return record.structuredContent as Record<string, unknown>;
  }
  if (Array.isArray(record.content)) {
    for (const item of record.content) {
      if (
        item &&
        typeof item === 'object' &&
        (item as { type?: unknown }).type === 'text' &&
        typeof (item as { text?: unknown }).text === 'string'
      ) {
        try {
          const parsed = JSON.parse((item as { text: string }).text) as unknown;
          if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
        } catch {
          // 非 JSON 文本忽略，继续回退到预设 output_path。
        }
      }
    }
  }
  return {};
}

function parseTimedWords(payload: Record<string, unknown>): NarrationWord[] {
  const rawList = Array.isArray(payload.subtitle_cues)
    ? payload.subtitle_cues
    : Array.isArray(payload.sentences)
      ? payload.sentences
      : [];
  let cursor = 0;
  const words: NarrationWord[] = [];
  for (const [index, item] of rawList.entries()) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const text = typeof entry.text === 'string' ? entry.text.trim() : '';
    const start =
      typeof entry.start === 'number' && Number.isFinite(entry.start) ? entry.start : -1;
    const end = typeof entry.end === 'number' && Number.isFinite(entry.end) ? entry.end : -1;
    if (!text || start < 0 || end <= start) continue;
    const startTick = Math.max(cursor, Math.round(start * TICKS_PER_SECOND));
    const endTick = Math.max(startTick + 1, Math.round(end * TICKS_PER_SECOND));
    cursor = endTick;
    words.push({ id: 'mcp-' + index, text, startTick, endTick });
  }
  return words;
}

function mcpAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error && signal.reason.name === 'TimeoutError') {
    return signal.reason;
  }
  return new Error('语音合成已取消');
}

/**
 * 本地 stdio MCP 语音合成长驻客户端：
 * 复用同一个子进程与已加载模型，按标准 JSON-RPC 2.0 握手并串行调用语音工具；
 * 在配置变更、异常退出或宿主关闭时自动回收子进程，避免残留大模型进程占用内存。
 */
export class McpSpeechClient {
  private readonly config: McpSpeechConfig;
  private child: ChildProcessWithoutNullStreams | undefined;
  private initialized: Promise<void> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private nextId = 1;
  private buffer = '';
  private stderrTail = '';
  private readonly pending = new Map<number, PendingRpc>();
  private disposed = false;

  constructor(config: McpSpeechConfig) {
    this.config = config;
  }

  /** 串行执行指定 MCP 工具，默认超时 5 分钟以覆盖本地大模型冷启动与推理。 */
  callTool(
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs = 300_000,
  ): Promise<Record<string, unknown>> {
    if (signal?.aborted) return Promise.reject(mcpAbortError(signal));
    const task = this.queue.then(() => this.runToolCall(toolName, args, signal, timeoutMs));
    this.queue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  /** 调用配置的配音工具生成单段 WAV，读取后立即清理临时目录。 */
  async synthesize(text: string, signal?: AbortSignal): Promise<McpSpeechResult> {
    if (signal?.aborted) throw mcpAbortError(signal);
    const tempDir = mkdtempSync(join(tmpdir(), 'linetest-mcp-tts-'));
    const outputPath = join(tempDir, 'speech.wav');
    try {
      const toolArgs: Record<string, unknown> = {
        text,
        output_path: outputPath,
        subtitles: false,
      };
      if (this.config.voice) toolArgs.voice = this.config.voice;
      if (this.config.processing) toolArgs.processing = this.config.processing;
      if (this.config.language) toolArgs.language = this.config.language;
      if (this.config.seed !== undefined) toolArgs.seed = this.config.seed;

      const payload = await this.callTool(this.config.toolName, toolArgs, signal);
      if (signal?.aborted) throw mcpAbortError(signal);
      const returnedPath =
        typeof payload.audio_path === 'string' && payload.audio_path.trim()
          ? payload.audio_path.trim()
          : outputPath;
      const targetPath = existsSync(returnedPath) ? returnedPath : outputPath;
      if (!existsSync(targetPath)) {
        throw new Error('本地 MCP 语音工具未产出 WAV 文件');
      }
      const wav = new Uint8Array(readFileSync(targetPath));
      if (signal?.aborted) throw mcpAbortError(signal);
      return { wav, words: parseTimedWords(payload) };
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }

  /** 终止底层 MCP 子进程并拒绝全部在途请求。 */
  dispose() {
    this.disposed = true;
    this.teardown(new Error('本地 MCP 语音客户端已关闭'));
  }

  private async runToolCall(
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs = 300_000,
  ): Promise<Record<string, unknown>> {
    if (this.disposed) throw new Error('本地 MCP 语音客户端已关闭');
    if (signal?.aborted) throw mcpAbortError(signal);
    await this.ensureConnected(signal);
    if (signal?.aborted) throw mcpAbortError(signal);
    const raw = await this.request(
      'tools/call',
      { name: toolName, arguments: args },
      signal,
      timeoutMs,
    );
    return extractToolPayload(raw);
  }

  private ensureConnected(signal?: AbortSignal): Promise<void> {
    if (this.initialized && this.child && !this.child.killed && this.child.exitCode === null) {
      return this.initialized;
    }
    const connect = (async () => {
      signal?.throwIfAborted();
      this.spawnChild();
      await this.request(
        'initialize',
        {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'linetest', version: '0.1.0' },
        },
        signal,
        30_000,
      );
      this.notify('notifications/initialized', {});
    })().catch((cause: unknown) => {
      this.teardown(cause instanceof Error ? cause : new Error(String(cause)));
      throw cause;
    });
    this.initialized = connect;
    return connect;
  }

  private spawnChild() {
    this.teardown(new Error('重启本地 MCP 语音进程'));
    this.buffer = '';
    this.stderrTail = '';
    const child = spawn(this.config.command, [...this.config.args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    });
    this.child = child;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.onStdout(chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-1200);
    });
    child.on('error', (err) => {
      this.teardown(new Error(`无法启动本地 MCP 语音服务：${err.message}`));
    });
    child.on('close', (code, sig) => {
      if (this.child !== child) return;
      const tail = this.stderrTail.trim();
      const detail = tail ? `（${tail.slice(-240)}）` : '';
      this.teardown(
        new Error(
          `本地 MCP 语音进程已退出（code=${String(code)}, signal=${String(sig)}）${detail}`,
        ),
      );
    });
  }

  private onStdout(chunk: string) {
    this.buffer += chunk;
    for (;;) {
      const idx = this.buffer.indexOf('\n');
      if (idx < 0) break;
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (typeof msg.id !== 'number') continue;
      const entry = this.pending.get(msg.id);
      if (!entry) continue;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as { message?: unknown };
        entry.reject(
          new Error(
            typeof errObj.message === 'string' ? errObj.message : '本地 MCP JSON-RPC 调用失败',
          ),
        );
      } else {
        entry.resolve(msg.result);
      }
    }
  }

  private notify(method: string, params: Record<string, unknown>) {
    if (!this.child?.stdin.writable) return;
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  private request(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs = 300_000,
  ): Promise<unknown> {
    const child = this.child;
    if (!child || !child.stdin.writable) {
      return Promise.reject(new Error('本地 MCP 语音进程未连接'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        clearTimeout(entry.timer);
        const reasonError = mcpAbortError(signal);
        // 遵循 MCP 标准发送取消通知，促使远端/本地语音服务立即中止当前句推理。
        this.notify('notifications/cancelled', { requestId: id, reason: reasonError.message });
        reject(reasonError);
      };
      if (signal?.aborted) {
        reject(mcpAbortError(signal));
        return;
      }
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        signal?.removeEventListener('abort', onAbort);
        const timeoutMessage = `本地 MCP 调用超时（${Math.round(timeoutMs / 1000)}s）：${method}`;
        this.notify('notifications/cancelled', { requestId: id, reason: timeoutMessage });
        reject(Object.assign(new Error(timeoutMessage), { name: 'TimeoutError' }));
      }, timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, {
        resolve: (value) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(value);
        },
        reject: (err) => {
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
        timer,
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  private teardown(reason: Error) {
    this.initialized = undefined;
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(reason);
    }
    const child = this.child;
    this.child = undefined;
    if (!child) return;
    try {
      child.stdin.end();
    } catch {
      // 忽略已关闭流
    }
    if (child.exitCode === null && !child.killed) {
      child.kill('SIGTERM');
    }
  }
}
