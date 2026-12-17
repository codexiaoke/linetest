import { publicToolError } from './tool-output.js';
import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import { Server, ProtocolError, ProtocolErrorCode, type Tool } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { VideoToolSchemas, type VideoToolName } from '@linetest/contracts';
import { z } from 'zod';
import {
  buildCompactMcpToolResult,
  parseVideoToolInput,
  mcpInputSchemaFor,
  restoreExtraToolInputSchema,
  sanitizeExtraToolOutput,
} from './compact-tools.js';
import { receiveLines } from './socket-lines.js';
import { buildQualityNote, buildTimingNote } from './tool-notes.js';

interface ExtraToolDescriptor {
  name: string;
  description: string;
  inputJsonSchema?: unknown;
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

const READY_SCHEMA = z.strictObject({
  ready: z.literal(true),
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

const REPLY_SCHEMA = z.union([
  z.strictObject({ id: z.string(), output: z.unknown() }),
  z.strictObject({ id: z.string(), error: z.string() }),
]);

function connectHostSocket(
  address: string,
  token: string,
  pending: Map<string, PendingCall>,
  server: Server,
) {
  const socket = createConnection(address);
  const ready = new Promise<ExtraToolDescriptor[]>((resolve, reject) => {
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
        resolve(readyMsg.data.extraTools ?? []);
        return;
      }
      const reply = REPLY_SCHEMA.parse(value);
      const task = pending.get(reply.id);
      pending.delete(reply.id);
      if ('error' in reply) task?.reject(new Error(reply.error));
      else task?.resolve(reply.output);
    });
  });
  return { socket, ready };
}

function buildExposedTools(extraTools: readonly ExtraToolDescriptor[]) {
  const plugins = new Map(
    extraTools.map((tool) => [
      tool.name,
      { ...tool, schema: restoreExtraToolInputSchema(tool.inputJsonSchema) },
    ]),
  );
  const tools: Tool[] = Object.entries(VideoToolSchemas).map(([name, { description }]) => ({
    name,
    description,
    inputSchema: mcpInputSchemaFor(name as VideoToolName),
  }));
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
  return { plugins, tools };
}

function createBridgeInvoker(
  socket: ReturnType<typeof createConnection>,
  pending: Map<string, PendingCall>,
) {
  return async (name: string, input: unknown, signal: AbortSignal) => {
    signal.throwIfAborted();
    const id = randomUUID();
    // MCP 取消不关闭长连接；移除本次等待后，宿主可能迟到的回包会被忽略。
    const cancel = () => {
      pending.get(id)?.reject(new Error('工具调用已取消'));
      pending.delete(id);
      if (!socket.destroyed) socket.write(JSON.stringify({ cancel: id }) + '\n');
    };
    const result = new Promise<unknown>((resolve, reject) => {
      pending.set(id, { resolve, reject });
    });
    signal.addEventListener('abort', cancel, { once: true });
    try {
      socket.write(JSON.stringify({ id, name, input }) + '\n');
      return await result;
    } finally {
      pending.delete(id);
      signal.removeEventListener('abort', cancel);
    }
  };
}

function registerToolCallHandler(
  server: Server,
  plugins: ReturnType<typeof buildExposedTools>['plugins'],
  invoke: ReturnType<typeof createBridgeInvoker>,
) {
  server.setRequestHandler('tools/call', async ({ params }, { mcpReq }) => {
    const { name } = params;
    const input = params.arguments ?? {};
    const plugin = plugins.get(name);
    if (!plugin && !Object.hasOwn(VideoToolSchemas, name))
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, '未知工具');
    try {
      if (plugin) {
        const checked = await plugin.schema.parseAsync(input);
        const output = await invoke(name, checked, mcpReq.signal);
        return server.projectCallToolResult(
          { content: [{ type: 'text', text: JSON.stringify(sanitizeExtraToolOutput(output)) }] },
          undefined,
        );
      }
      const toolName = name as VideoToolName;
      const checked = parseVideoToolInput(toolName, input);
      const output = VideoToolSchemas[toolName].output.parse(
        await invoke(name, checked, mcpReq.signal),
      );
      const compact = buildCompactMcpToolResult(output as Record<string, unknown>);
      const record = output as Record<string, unknown>;
      if (typeof record.markdown !== 'string' || record.outline) {
        const note = [buildTimingNote(record).trim(), buildQualityNote(record).trim()]
          .filter(Boolean)
          .join('\n');
        // 保持既有 JSON 文本块合法，避免破坏按 JSON 解析首块的 MCP 客户端；时间与质感提示以独立文本块附给模型。
        if (note) compact.content = [...compact.content, { type: 'text', text: note }];
      }
      return server.projectCallToolResult(compact, undefined);
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: publicToolError(error) }] };
    }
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
    const { plugins, tools } = buildExposedTools(await ready);
    server.setRequestHandler('tools/list', () => ({ tools }));
    registerToolCallHandler(server, plugins, createBridgeInvoker(socket, pending));
    server.onclose = () => socket.destroy();
    await server.connect(new StdioServerTransport());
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
