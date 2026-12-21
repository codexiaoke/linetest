import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { MessageChannelMain, utilityProcess } from 'electron';
import { desktopPackageRoot } from '../../infra/app-paths.js';
import {
  PROBE_TIMEOUT_MS,
  WorkerReplySchema,
  WorkerRequestSchema,
  type WorkerErrorCode,
  type WorkerTurn,
  type WorkerTurnEvent,
  type WorkerPayload,
  type WorkerVision,
  type WorkerListConfig,
  type WorkerCompact,
  type WorkerToolResult,
  type WorkerPong,
  type WorkerProbe,
  type WorkerReply,
  type WorkerRequest,
  type WorkerSimulation,
} from './worker-protocol.js';

/** 每个宿主只拥有一个进程。失败和关闭都是终态，重建须分配新端口与请求编号。 */
export type WorkerState = 'idle' | 'starting' | 'ready' | 'disposing' | 'disposed' | 'failed';

// 桌面启动时预先配置同一内存分区，避免首次模型请求早于代理设置。
export const BUILTIN_DIRECTOR_PARTITION = 'linetest-builtin-director';

interface WorkerOptions {
  entryPath?: string;
  onStateChange?: (state: WorkerState) => void;
  testMode?: boolean;
}

interface Pending {
  timer: NodeJS.Timeout | undefined;
  resolve: (reply: WorkerReply) => void;
  reject: (error: Error) => void;
}

const diagnostics: Record<WorkerErrorCode, string> = {
  invalid_request: '请检查内置导演厂商、模型和 Key',
  unsupported: '内置导演暂不支持此操作',
  connection_failed: '模型连接失败，请检查地址、网络和 Key',
  timeout: '模型连接测试超时',
  stream_error: '模型响应流意外中断',
};

function workerPath() {
  const file = 'builtin-worker/worker-entry.mjs';
  const packaged = process.resourcesPath && join(process.resourcesPath, file);
  if (packaged && existsSync(packaged)) return packaged;
  return join(desktopPackageRoot(), 'out', file);
}

function launch(options: WorkerOptions) {
  // Chromium 负责系统网络配置，不继承 shell 代理、模型 Key、Node 选项或用户 HOME。
  const env = { PI_OFFLINE: '1', ...(options.testMode && { LINETEST_WORKER_TEST: '1' }) };
  return utilityProcess.fork(options.entryPath ?? workerPath(), [], {
    env,
    serviceName: 'Linetest Builtin Director',
    partition: BUILTIN_DIRECTOR_PARTITION,
    stdio: 'ignore',
  });
}

/** 持有传输和超时的唯一所有权。调用方只看到经过协议校验的结果和固定诊断。 */
export class BuiltinWorkerHost {
  private state: WorkerState = 'idle';
  private child?: Electron.UtilityProcess;
  private port?: Electron.MessagePortMain;
  private sequence = 0;
  private readonly pending = new Map<number, Pending>();
  private closing?: Promise<void>;
  private finishClosing?: () => void;

  constructor(private readonly options: WorkerOptions = {}) {}

  /** 首次 ping 成功之前不接受业务请求，超时或启动失败都必须回收进程。 */
  async start(): Promise<WorkerPong> {
    if (this.state !== 'idle') throw new Error('内置导演不能重复启动');
    this.changeState('starting');
    try {
      this.ensureState('starting');
      const child = launch(this.options);
      this.child = child;
      child.once('exit', () => this.finish('内置导演进程意外退出', false));
      child.once('error', () => this.finish('内置导演进程发生致命错误'));
      const { port1, port2 } = new MessageChannelMain();
      this.port = port1;
      port1.on('message', ({ data }) => this.receive(data));
      port1.once('close', () => {
        if (this.state !== 'disposing') this.finish('内置导演通信已断开');
      });
      port1.start();
      child.postMessage(null, [port2]);
      const result = await this.request({ type: 'ping', id: ++this.sequence }, 10_000);
      // 回包和恢复 await 之间可能发生退出或主动关闭，终态不可逆。
      this.ensureState('starting');
      if (
        result.type !== 'pong' ||
        !result.cleanEnv ||
        !result.netFetchAvailable ||
        !result.agentCoreAvailable
      )
        throw new Error('内置导演启动自检失败');
      this.changeState('ready');
      return result;
    } catch (error) {
      if (!this.closing) this.finish('内置导演启动失败');
      throw error;
    }
  }

  /** 诊断不含任何环境值或模型凭据。 */
  async ping(): Promise<WorkerPong> {
    this.ensureState('ready');
    const result = await this.request({ type: 'ping', id: ++this.sequence }, 5_000);
    if (result.type !== 'pong') throw new Error('内置导演握手响应异常');
    return result;
  }

  /** 给子进程的 20 秒网络截止时间留出端口回传余量，防止主进程无限等待。 */
  async probeConnection(config: WorkerProbe) {
    this.ensureState('ready');
    const result = await this.request(
      { type: 'probe_connection', id: ++this.sequence, config },
      (config.timeoutMs ?? PROBE_TIMEOUT_MS) + 1_000,
    );
    if (result.type !== 'probe_result') throw new Error('内置导演连接测试响应异常');
  }

  private readonly listeners = new Set<(event: WorkerTurnEvent) => void>();
  /** 同端口可复用多个对话，调用方按 turnId 绑定日志。 */
  subscribeTurnEvents(listener: (event: WorkerTurnEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private async rpc<T extends WorkerReply['type']>(
    request: WorkerRequest,
    type: T,
    timeout = 5000,
  ) {
    this.ensureState('ready');
    const reply = await this.request(request, timeout);
    if (reply.type !== type) throw new Error('内置导演响应异常');
    return reply as Extract<WorkerReply, { type: T }>;
  }
  fetchModels(config: WorkerListConfig) {
    return this.rpc({ type: 'fetch_models', id: ++this.sequence, config }, 'models_result', 16000);
  }
  visionAnalyze(input: WorkerPayload<WorkerVision>) {
    return this.rpc(
      { ...input, type: 'vision_analyze', id: ++this.sequence },
      'vision_result',
      61000,
    );
  }
  /** 工具可能等待创作者交互，整个回合不套用单次模型连接的短截止时间。 */
  startTurn(input: WorkerPayload<WorkerTurn>) {
    return this.rpc({ ...input, type: 'start_turn', id: ++this.sequence }, 'turn_ended', 0);
  }
  cancelTurn(turnId: string) {
    return this.rpc({ type: 'cancel_turn', id: ++this.sequence, turnId }, 'ack');
  }
  steerTurn(turnId: string, text: string) {
    return this.rpc({ type: 'steer_turn', id: ++this.sequence, turnId, text }, 'ack');
  }
  compactTurn(input: WorkerPayload<WorkerCompact>) {
    return this.rpc(
      { ...input, type: 'compact_turn', id: ++this.sequence },
      'compact_result',
      75_000,
    );
  }
  sendToolResult(input: WorkerPayload<WorkerToolResult>) {
    return this.rpc({ ...input, type: 'tool_result', id: ++this.sequence }, 'ack');
  }

  /** 测试标志只在创建进程时传入，正式进程也会独立拒绝故障注入。 */
  async testErrorIsolation(action: WorkerSimulation) {
    this.ensureState('ready');
    await this.request({ type: 'test_error_isolation', id: ++this.sequence, action }, 5_000);
    throw new Error('未捕获模拟异常');
  }

  /** 先停止接单和拒绝在途请求，等待实际 exit。即使收到了 disposed，进程逾期未退也要强杀。 */
  dispose(): Promise<void> {
    if (this.closing) return this.closing;
    if (this.state === 'disposed' || this.state === 'failed') return Promise.resolve();
    this.closing = new Promise<void>((resolve) => {
      const timer = setTimeout(() => this.forceClose(), 2_000);
      this.finishClosing = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    this.changeState('disposing');
    this.rejectAll(new Error('内置导演已关闭'));
    try {
      if (this.port)
        this.port.postMessage({ type: 'dispose', id: ++this.sequence } satisfies WorkerRequest);
      else this.finish('内置导演已关闭');
    } catch {
      this.finish('内置导演通信已断开');
    }
    return this.closing;
  }

  // Electron 的 child.kill() 在 POSIX 只发 SIGTERM，无法保证停滞的进程退出。
  private forceClose() {
    const pid = this.child?.pid;
    if (pid && pid > 0) {
      try {
        process.kill(pid, 'SIGKILL');
        return this.finish('内置导演关闭超时', false);
      } catch {
        // 正常退出和定时器可能相撞，交还 Electron 处理尚未启动或已退出的子进程。
      }
    }
    this.finish('内置导演关闭超时');
  }

  private request(request: WorkerRequest, timeoutMs: number): Promise<WorkerReply> {
    const checked = WorkerRequestSchema.safeParse(request);
    if (!checked.success || !this.port) throw new Error(diagnostics.invalid_request);
    const port = this.port;
    const { id } = request;
    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs === 0
          ? undefined
          : setTimeout(() => {
              this.pending.delete(id);
              reject(new Error('内置导演请求超时'));
            }, timeoutMs);
      this.pending.set(id, { timer, resolve, reject });
      try {
        port.postMessage(checked.data);
      } catch {
        this.finish('内置导演通信已断开');
      }
    });
  }

  private receive(data: unknown) {
    const result = WorkerReplySchema.safeParse(data);
    if (!result.success) return this.finish('内置导演返回了无效消息');
    const reply = result.data;
    if (reply.type === 'fatal') return this.finish('内置导演进程发生致命错误');
    if ('turnId' in reply && this.state === 'ready') {
      for (const listener of this.listeners) listener(reply);
    }
    if (!('id' in reply)) return;
    const pending = this.pending.get(reply.id);
    if (!pending) return;
    this.pending.delete(reply.id);
    clearTimeout(pending.timer);
    if (reply.type === 'error') pending.reject(new Error(diagnostics[reply.code]));
    else pending.resolve(reply);
  }

  private rejectAll(error: Error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  // 端口断开、进程错误和退出可能连续到达；只允许一次终态通知和资源释放。
  private finish(message: string, kill = true) {
    if (this.state === 'failed' || this.state === 'disposed') return;
    this.changeState(this.state === 'disposing' ? 'disposed' : 'failed');
    this.rejectAll(new Error(message));
    this.listeners.clear();
    this.port?.close();
    if (kill) this.child?.kill();
    delete this.child;
    delete this.port;
    this.finishClosing?.();
    delete this.finishClosing;
  }

  private changeState(state: WorkerState) {
    this.state = state;
    this.options.onStateChange?.(state);
  }

  private ensureState(expected: WorkerState) {
    if (this.state !== expected) throw new Error('内置导演未就绪');
  }
}
