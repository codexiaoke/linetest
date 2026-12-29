import { publicToolError } from './tool-output.js';
import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import { Server, ProtocolError, ProtocolErrorCode, type Tool } from '@modelcontextprotocol/server';
import { SteerTransport } from './steer-transport.js';
import {
  SUBAGENT_READ_ONLY_VIDEO_TOOLS,
  VideoToolSchemas,
  type SubagentReadOnlyVideoToolName,
  type VideoToolName,
} from '@linetest/contracts';
import { z } from 'zod';
import {
  buildCompactMcpToolResult,
  buildPluginMcpToolResult,
  parseVideoToolInput,
  mcpInputSchemaFor,
  readOnlyVideoToolSpec,
  restoreExtraToolInputSchema,
} from './compact-tools.js';
import { receiveLines } from './socket-lines.js';
import { buildQualityNote, buildTimingNote } from './tool-notes.js';

interface ExtraToolDescriptor {
  name: string;
  description: string;
  inputJsonSchema?: unknown;
}

interface PendingCall {
  resolve: (value: BridgeReply) => void;
  reject: (error: Error) => void;
}

const READY_SCHEMA = z.strictObject({
  ready: z.literal(true),
  allowedTools: z.array(z.string().min(1)).optional(),
  readOnly: z.literal(true).optional(),
  extraTools: z
    .array(
      z.strictObject({
        name: z.string().min(1),
        description: z.string().min(1),
        inputJsonSchema: z.unknown().optional(),
      }),
    )
    .optional(),
});

interface BridgeReadyInfo {
  readonly allowedTools?: readonly string[] | undefined;
  readonly readOnly?: boolean | undefined;
  readonly extraTools: readonly ExtraToolDescriptor[];
}

const replyFields = { id: z.string(), notice: z.string().optional(), steer: z.string().optional() };
const REPLY_SCHEMA = z.union([
  z.strictObject({ ...replyFields, output: z.unknown() }),
  z.strictObject({ ...replyFields, error: z.string() }),
]);
type BridgeReply = z.infer<typeof REPLY_SCHEMA>;

function connectHostSocket(
  address: string,
  token: string,
  pending: Map<string, PendingCall>,
  server: Server,
) {
  const socket = createConnection(address);
  const ready = new Promise<BridgeReadyInfo>((resolve, reject) => {
    socket.once('connect', () => socket.write(JSON.stringify({ token }) + '\n'));
    socket.on('error', reject);
    socket.once('close', () => {
      const error = new Error('宿主工具连接已关闭');
      reject(error);
      for (const task of pending.values()) task.reject(error);
      pending.clear();
      void server.close().catch((e) => console.error(e));
    });
    receiveLines(socket, (value) => {
      const readyMsg = READY_SCHEMA.safeParse(value);
      if (readyMsg.success) {
        resolve({
          allowedTools: readyMsg.data.allowedTools,
          readOnly: readyMsg.data.readOnly,
          extraTools: readyMsg.data.extraTools ?? [],
        });
        return;
      }
      const reply = REPLY_SCHEMA.parse(value);
      const task = pending.get(reply.id);
      pending.delete(reply.id);
      task?.resolve(reply);
    });
  });
  return { socket, ready };
}

const READ_ONLY_TOOL_NAMES = new Set<string>(SUBAGENT_READ_ONLY_VIDEO_TOOLS);

function buildExposedTools({ allowedTools, readOnly, extraTools }: BridgeReadyInfo) {
  const allowed = allowedTools ? new Set(allowedTools) : undefined;
  const plugins = new Map(
    extraTools.map((tool) => [
      tool.name,
      { ...tool, schema: restoreExtraToolInputSchema(tool.inputJsonSchema) },
    ]),
  );
  const tools: Tool[] = Object.entries(VideoToolSchemas)
    .filter(([name]) => !allowed || allowed.has(name))
    .map(([name, { description }]) => {
      if (readOnly && READ_ONLY_TOOL_NAMES.has(name)) {
        const spec = readOnlyVideoToolSpec(name as SubagentReadOnlyVideoToolName);
        return {
          name,
          description: spec.description,
          inputSchema: spec.parameters as Tool['inputSchema'],
        };
      }
      return {
        name,
        description,
        inputSchema: mcpInputSchemaFor(name as VideoToolName),
      };
    });
  for (const { name, description, schema } of plugins.values()) {
    const json = z.toJSONSchema(schema, { io: 'input' });
    if (json.type !== undefined && json.type !== 'object')
      throw new Error('插件工具参数必须是对象：' + name);
    tools.push({
      name,
      description,
      inputSchema: { ...z.record(z.string(), z.json()).parse(json), type: 'object' },
    });
  }
  return { allowed, plugins, tools };
}

function createBridgeInvoker(
  socket: ReturnType<typeof createConnection>,
  pending: Map<string, PendingCall>,
) {
  return async (name: string, input: unknown, signal: AbortSignal, validationError?: string) => {
    signal.throwIfAborted();
    const id = randomUUID();
    // MCP 取消不关闭长连接；移除本次等待后，宿主可能迟到的回包会被忽略。
    const cancel = () => {
      pending.get(id)?.reject(new Error('工具调用已取消'));
      pending.delete(id);
      if (!socket.destroyed) socket.write(JSON.stringify({ cancel: id }) + '\n');
    };
    const result = new Promise<BridgeReply>((resolve, reject) => {
      pending.set(id, { resolve, reject });
    });
    signal.addEventListener('abort', cancel, { once: true });
    try {
      socket.write(JSON.stringify({ id, name, input, validationError }) + '\n');
      return await result;
    } finally {
      pending.delete(id);
      signal.removeEventListener('abort', cancel);
    }
  };
}

function toolResult(server: Server, name: string, plugin: boolean, reply: BridgeReply) {
  try {
    if ('error' in reply) throw new Error(reply.error);
    if (plugin)
      return server.projectCallToolResult(buildPluginMcpToolResult(reply.output), undefined);
    const record = VideoToolSchemas[name as VideoToolName].output.parse(reply.output) as Record<
      string,
      unknown
    >;
    const compact = buildCompactMcpToolResult(record);
    const note =
      typeof record.markdown !== 'string' || record.outline
        ? [buildTimingNote(record).trim(), buildQualityNote(record).trim()]
            .filter(Boolean)
            .join('\n')
        : '';
    // 保持既有 JSON 文本块合法，时间与质感提示以独立文本块附给模型。
    if (note) compact.content = [...compact.content, { type: 'text', text: note }];
    // 有的客户端（如 Codex 在脚本里调工具）只读 structuredContent，提示也要放一份进去。
    if (note && compact.structuredContent)
      compact.structuredContent = { hostNotes: note, ...compact.structuredContent };
    return server.projectCallToolResult(compact, undefined);
  } catch (error) {
    return { isError: true, content: [{ type: 'text' as const, text: publicToolError(error) }] };
  }
}

function attachReplyNotes(result: ReturnType<typeof toolResult>, reply: BridgeReply) {
  const notes = [reply.notice, reply.steer].flatMap((text) =>
    text ? [{ type: 'text' as const, text }] : [],
  );
  // 只读 structuredContent 的客户端看不到追加的文本块，插话同时放在结构化结果的最前面。
  const structured: unknown = 'structuredContent' in result ? result.structuredContent : undefined;
  return {
    ...result,
    content: [...result.content, ...notes],
    ...(structured !== null &&
      typeof structured === 'object' && {
        structuredContent: {
          ...(reply.steer && { userSteer: reply.steer }),
          ...(reply.notice && { permissionNotice: reply.notice }),
          ...structured,
        },
      }),
  };
}

function registerToolCallHandler(
  server: Server,
  exposed: Pick<ReturnType<typeof buildExposedTools>, 'allowed' | 'plugins'>,
  invoke: ReturnType<typeof createBridgeInvoker>,
  transport: SteerTransport,
) {
  const { allowed, plugins } = exposed;
  server.setRequestHandler('tools/call', async ({ params }, { mcpReq }) => {
    const { name } = params;
    const input = params.arguments ?? {};
    const plugin = plugins.get(name);
    const coreAllowed = Object.hasOwn(VideoToolSchemas, name) && (!allowed || allowed.has(name));
    if (!plugin && !coreAllowed)
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, '未知工具');
    let checked: unknown;
    let validationError: string | undefined;
    try {
      checked = plugin
        ? await plugin.schema.parseAsync(input)
        : parseVideoToolInput(name as VideoToolName, input);
    } catch (error) {
      // 前置校验失败也走宿主回执，由宿主附上本轮插话，绝不执行无效参数。
      checked = null;
      validationError = publicToolError(error);
    }
    const reply = await invoke(name, checked, mcpReq.signal, validationError);
    const result = toolResult(server, name, Boolean(plugin), reply);
    if (!reply.steer && !reply.notice) return result;
    if (reply.steer) transport.track(mcpReq.id, reply.id, mcpReq.signal);
    return attachReplyNotes(result, reply);
  });
}

async function serve() {
  const address = process.env.LINETEST_SOCKET;
  const token = process.env.LINETEST_TOKEN;
  if (!address || !token) throw new Error('缺少宿主会话');
  delete process.env.LINETEST_TOKEN;
  const server = new Server(
    { name: 'linetest', version: '1.0.0' },
    { capabilities: { tools: { listChanged: true } } },
  );
  const pending = new Map<string, PendingCall>();
  const { socket, ready } = connectHostSocket(address, token, pending, server);
  try {
    const { allowed, plugins, tools } = buildExposedTools(await ready);
    server.setRequestHandler('tools/list', () => ({ tools }));
    const transport = new SteerTransport(socket);
    registerToolCallHandler(
      server,
      { allowed, plugins },
      createBridgeInvoker(socket, pending),
      transport,
    );
    server.onclose = () => socket.destroy();
    await server.connect(transport);
  } catch (error) {
    socket.destroy();
    throw error;
  }
}
// stdout 专用于 MCP NDJSON，宿主关闭或上游 stdin 结束时双向释放资源。
serve().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
