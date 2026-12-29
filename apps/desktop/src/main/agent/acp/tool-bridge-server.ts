import {
  allowedAcpLocalPathObjects,
  publicToolError,
  publicToolField,
} from '../../../acp-bridge/tool-output.js';
import { parseVideoToolInput } from '../../../acp-bridge/compact-tools.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { VideoToolSchemas, type VideoToolName } from '@linetest/contracts';
import type { AgentToolDefinition } from '@linetest/plugin-sdk';
import { receiveLines } from '../../../acp-bridge/socket-lines.js';
import type { AcpSteering } from '../session/acp-steering.js';

const coreToolNames = new Set<string>(Object.keys(VideoToolSchemas));

const callSchema = z.strictObject({
  id: z.string(),
  name: z.string().min(1),
  input: z.unknown(),
  validationError: z.string().optional(),
});
const deliveredSchema = z.strictObject({ delivered: z.string() });
const cancelSchema = z.strictObject({ cancel: z.string() });

export interface ToolBridgeOptions {
  readonly allowedTools?: readonly VideoToolName[];
  readonly readOnly?: boolean;
}

function isBridgeOptions(
  value: readonly VideoToolName[] | ToolBridgeOptions | undefined,
): value is ToolBridgeOptions {
  return Boolean(value) && !Array.isArray(value);
}

/** 每个会话只允许一条已认证连接；断线后凭同一密钥重连，会话关闭后密钥失效。 */
export class ToolBridgeServer {
  readonly token = randomBytes(32).toString('hex');
  /** 会话独占的 0700 目录也承载 Pi 的受控工作目录；与套接字一起回收。 */
  readonly directory = mkdtempSync(join(tmpdir(), 'lt-'));
  readonly address =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\linetest-' + randomUUID()
      : join(this.directory, 'bridge.sock');
  /** 仅在 session/prompt 正在收流时设置，过期工具不能取走下一轮插话。 */
  steering: AcpSteering | undefined;
  private readonly clients = new Set<Socket>();
  private active: Socket | undefined;
  private closed = false;
  private readonly server = createServer((socket) => this.attach(socket));
  private readonly extraTools = new Map<string, AgentToolDefinition>();
  private readonly allowedCoreTools: ReadonlySet<string> | undefined;
  private readonly readOnly: boolean;
  constructor(
    private readonly call: (
      name: VideoToolName,
      input: unknown,
      signal: AbortSignal,
    ) => Promise<unknown>,
    pluginTools: readonly AgentToolDefinition[] = [],
    private readonly turnSignal?: () => AbortSignal | undefined,
    allowedOrOptions?: readonly VideoToolName[] | ToolBridgeOptions,
  ) {
    const options = isBridgeOptions(allowedOrOptions) ? allowedOrOptions : undefined;
    const allowedTools = options
      ? options.allowedTools
      : (allowedOrOptions as readonly VideoToolName[] | undefined);
    this.allowedCoreTools = allowedTools ? new Set<string>(allowedTools) : undefined;
    this.readOnly = Boolean(options?.readOnly);
    for (const tool of pluginTools) {
      if (!coreToolNames.has(tool.name) && !tool.requiresConfirmation) {
        this.extraTools.set(tool.name, tool);
      }
    }
  }
  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.address, () => {
        this.server.off('error', reject);
        resolve();
      });
    });
  }
  private serializeExtraTools() {
    return [...this.extraTools.values()].map((tool) => {
      let inputJsonSchema: unknown;
      try {
        inputJsonSchema = z.toJSONSchema(tool.inputSchema);
      } catch {
        // 非标准 Zod 节点无法转 JSON Schema 时由桥接侧回退到通用对象。
      }
      return {
        name: tool.name,
        description: tool.description,
        ...(inputJsonSchema !== undefined ? { inputJsonSchema } : {}),
      };
    });
  }
  private authenticate(socket: Socket, value: unknown) {
    if (
      this.closed ||
      this.active ||
      !z.strictObject({ token: z.literal(this.token) }).safeParse(value).success
    ) {
      socket.destroy();
      return;
    }
    this.active = socket;
    socket.setTimeout(0);
    const extraTools = this.serializeExtraTools();
    socket.write(
      JSON.stringify({
        ready: true,
        ...(this.allowedCoreTools ? { allowedTools: [...this.allowedCoreTools] } : {}),
        ...(this.readOnly ? { readOnly: true } : {}),
        ...(extraTools.length ? { extraTools } : {}),
      }) + '\n',
    );
  }
  private async executeInvocation(name: string, input: unknown, signal: AbortSignal) {
    signal.throwIfAborted();
    if (coreToolNames.has(name)) {
      if (this.allowedCoreTools && !this.allowedCoreTools.has(name)) {
        throw new Error('当前会话不允许调用工具：' + name);
      }
      const toolName = name as VideoToolName;
      const checked = parseVideoToolInput(toolName, input);
      const result = await this.call(toolName, checked, signal);
      return VideoToolSchemas[toolName].output.parse(result);
    }
    const pluginTool = this.extraTools.get(name);
    if (!pluginTool) throw new Error('未知工具：' + name);
    return pluginTool.invoke(input, { signal });
  }
  private async respond(socket: Socket, call: z.infer<typeof callSchema>, signal: AbortSignal) {
    const { id, name, input, validationError } = call;
    const steering = this.steering;
    let result: { output: unknown } | { error: string };
    try {
      if (validationError) throw new Error(validationError);
      const output = await this.executeInvocation(name, input, signal);
      signal.throwIfAborted();
      result = { output };
    } catch (error) {
      result = { error: publicToolError(error) };
    }
    if (socket.destroyed || socket !== this.active) return;
    const known = coreToolNames.has(name) || this.extraTools.has(name);
    const active = known && !signal.aborted && steering === this.steering ? steering : undefined;
    const steer = active?.offer(id);
    // decline 可以直接续做，适配器只读取选项 ID。下次工具回执单独附上宿主说明。
    const notice = active?.offerNotice();
    const reply = { id, ...result, steer, notice };
    const allowedPaths =
      'output' in result ? allowedAcpLocalPathObjects(name, result.output) : undefined;
    try {
      // 仅保留用户原文，以及经宿主核验的核心素材/授权目录/参考目录对象身份上的真实路径。
      socket.write(
        JSON.stringify(reply, function (key, value: unknown) {
          if (allowedPaths?.has(this) && (key === 'path' || key === 'localPath')) return value;
          return this === reply && key === 'steer' ? value : publicToolField(key, value);
        }) + '\n',
      );
    } catch (error) {
      socket.write(JSON.stringify({ id, error: publicToolError(error), steer, notice }) + '\n');
    }
  }

  private handleMessage(socket: Socket, value: unknown, requests: Map<string, AbortController>) {
    if (socket.destroyed) return;
    if (this.active !== socket) {
      this.authenticate(socket, value);
      return;
    }
    const delivered = deliveredSchema.safeParse(value);
    if (delivered.success) {
      this.steering?.settle(delivered.data.delivered, !this.turnSignal?.()?.aborted);
      return;
    }
    // 取消只作用于本条已认证连接的对应调用，迟到或重复的通知不影响其它工具。
    const cancellation = cancelSchema.safeParse(value);
    if (cancellation.success) {
      const { cancel } = cancellation.data;
      requests.get(cancel)?.abort();
      this.steering?.settle(cancel, false);
      return;
    }
    const call = callSchema.parse(value);
    const { id } = call;
    if (requests.has(id)) {
      socket.destroy();
      return;
    }
    const request = new AbortController();
    requests.set(id, request);
    // 在分派时捕获回合信号，后续回合不会复用已取消的信号。
    const turn = this.turnSignal?.();
    const signal = turn ? AbortSignal.any([request.signal, turn]) : request.signal;
    void this.respond(socket, call, signal)
      .catch(() => socket.destroy())
      .finally(() => requests.delete(id));
  }
  private attach(socket: Socket) {
    this.clients.add(socket);
    socket.on('error', () => socket.destroy());
    const requests = new Map<string, AbortController>();
    const disconnect = () => {
      if (this.active === socket) {
        this.active = undefined;
        this.steering?.disconnect();
      }
      for (const request of requests.values()) request.abort();
      requests.clear();
    };
    socket.once('end', disconnect);
    socket.once('close', () => {
      disconnect();
      this.clients.delete(socket);
    });
    socket.setTimeout(5000, () => socket.destroy());
    receiveLines(socket, (value) => this.handleMessage(socket, value, requests));
  }
  async close() {
    this.closed = true;
    for (const socket of this.clients) socket.destroy();
    try {
      if (this.server.listening)
        await new Promise<void>((resolve, reject) =>
          this.server.close((error) => (error ? reject(error) : resolve())),
        );
    } finally {
      // Windows 可能在进程树退出后才释放工作目录句柄。异步退避避免卡住主线程，重试用尽仍向上报错。
      await rm(this.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}
