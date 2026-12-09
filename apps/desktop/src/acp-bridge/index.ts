import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { VideoToolSchemas, type VideoToolName } from '@linetest/contracts';
import { z } from 'zod';
import {
  buildCompactMcpToolResult,
  formatToolInputError,
  mcpInputSchemaFor,
  restoreExtraToolInputSchema,
  sanitizeExtraToolOutput,
} from './compact-tools.js';
import { receiveLines } from './socket-lines.js';

async function serve() {
  const address = process.env.LINETEST_SOCKET,
    token = process.env.LINETEST_TOKEN;
  if (!address || !token) throw new Error('缺少宿主会话');
  delete process.env.LINETEST_TOKEN;
  const socket = createConnection(address);
  const server = new McpServer({ name: 'linetest', version: '1.0.0' });
  const pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  const readySchema = z.strictObject({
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
  const ready = new Promise<{ name: string; description: string; inputJsonSchema?: unknown }[]>(
    (resolve, reject) => {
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
        const readyMsg = readySchema.safeParse(value);
        if (readyMsg.success) {
          resolve(readyMsg.data.extraTools ?? []);
          return;
        }
        const reply = z
          .union([
            z.strictObject({ id: z.string(), output: z.unknown() }),
            z.strictObject({ id: z.string(), error: z.string() }),
          ])
          .parse(value);
        const task = pending.get(reply.id);
        pending.delete(reply.id);
        if ('error' in reply) task?.reject(new Error(reply.error));
        else task?.resolve(reply.output);
      });
    },
  );
  try {
    const extraTools = await ready;
    for (const [rawName, schemas] of Object.entries(VideoToolSchemas)) {
      const name = rawName as VideoToolName;
      // 仅向 MCP tools/list 暴露精简输入契约，避免巨型输入/输出 JSON Schema 挤占代理上下文；
      // 每次调用仍严格执行 schemas.input/output 校验并向模型返回低噪点紧凑回执。
      server.registerTool(
        name,
        {
          description: schemas.description,
          inputSchema: mcpInputSchemaFor(name),
        },
        async (input: unknown) => {
          const checked = schemas.input.safeParse(input);
          if (!checked.success) throw new Error(formatToolInputError(name, checked.error));
          const id = randomUUID();
          const output = await new Promise<unknown>((resolve, reject) => {
            pending.set(id, { resolve, reject });
            socket.write(JSON.stringify({ id, name, input: checked.data }) + '\n');
          });
          const parsed = schemas.output.parse(output) as Record<string, unknown>;
          return buildCompactMcpToolResult(parsed);
        },
      );
    }
    for (const tool of extraTools) {
      server.registerTool(
        tool.name,
        {
          description: tool.description,
          inputSchema: restoreExtraToolInputSchema(tool.inputJsonSchema),
        },
        async (input: unknown) => {
          const id = randomUUID();
          const output = await new Promise<unknown>((resolve, reject) => {
            pending.set(id, { resolve, reject });
            socket.write(JSON.stringify({ id, name: tool.name, input }) + '\n');
          });
          return {
            content: [
              { type: 'text' as const, text: JSON.stringify(sanitizeExtraToolOutput(output)) },
            ],
          };
        },
      );
    }
    server.server.onclose = () => socket.destroy();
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
