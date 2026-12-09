import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { VideoToolSchemas } from '@linetest/contracts';
import { z } from 'zod';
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
      .array(z.strictObject({ name: z.string().min(1), description: z.string().min(1) }))
      .optional(),
  });
  const ready = new Promise<{ name: string; description: string }[]>((resolve, reject) => {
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
  });
  try {
    const extraTools = await ready;
    for (const [name, schemas] of Object.entries(VideoToolSchemas)) {
      // 仅向 MCP tools/list 暴露输入契约，避免 12 个修改卡工具重复展开近 1 MB 输出 JSON Schema 挤占代理上下文；
      // 每次调用仍严格执行 schemas.output.parse(output) 并返回 structuredContent。
      server.registerTool(
        name,
        {
          description: schemas.description,
          inputSchema: schemas.input,
        },
        async (input: unknown) => {
          const id = randomUUID();
          const output = await new Promise<unknown>((resolve, reject) => {
            pending.set(id, { resolve, reject });
            socket.write(JSON.stringify({ id, name, input: schemas.input.parse(input) }) + '\n');
          });
          const parsed = schemas.output.parse(output);
          if ('frames' in parsed) {
            // structuredContent 与文本块只放紧凑的帧号与排版检查结果，绝不重复塞入 Base64 图像以防上下文膨胀。
            const summary = {
              frames: parsed.frames.map(({ frameIndex, issues }) => ({ frameIndex, issues })),
              ...(parsed.contactSheet ? { contactSheet: true } : {}),
            };
            const images = parsed.contactSheet
              ? [{ type: 'image' as const, ...parsed.contactSheet }]
              : parsed.frames.flatMap((frame) =>
                  frame.image ? [{ type: 'image' as const, ...frame.image }] : [],
                );
            return {
              structuredContent: summary,
              content: [...images, { type: 'text' as const, text: JSON.stringify(summary) }],
            };
          }
          return {
            structuredContent: parsed,
            content: [{ type: 'text' as const, text: JSON.stringify(parsed) }],
          };
        },
      );
    }
    for (const tool of extraTools) {
      server.registerTool(
        tool.name,
        {
          description: tool.description,
          inputSchema: z.record(z.string(), z.unknown()),
        },
        async (input: unknown) => {
          const id = randomUUID();
          const output = await new Promise<unknown>((resolve, reject) => {
            pending.set(id, { resolve, reject });
            socket.write(JSON.stringify({ id, name: tool.name, input }) + '\n');
          });
          return {
            content: [{ type: 'text' as const, text: JSON.stringify(output) }],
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
