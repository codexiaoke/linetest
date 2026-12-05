import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { VideoToolSchemas, type VideoToolName } from '@linetest/contracts';
import { receiveLines } from '../acp-bridge/socket-lines.js';

const callSchema = z.strictObject({
  id: z.string(),
  name: z.enum(Object.keys(VideoToolSchemas) as VideoToolName[]),
  input: z.unknown(),
});
/** 每个会话只允许一条已认证连接；断线后凭同一密钥重连，会话关闭后密钥失效。 */
export class ToolBridgeServer {
  readonly token = randomBytes(32).toString('hex');
  /** 会话独占的 0700 目录也承载 Pi 的受控工作目录；与套接字一起回收。 */
  readonly directory = mkdtempSync(join(tmpdir(), 'lt-'));
  readonly address =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\linetest-' + randomUUID()
      : join(this.directory, 'bridge.sock');
  private readonly clients = new Set<Socket>();
  private active: Socket | undefined;
  private closed = false;
  private readonly server = createServer((socket) => this.attach(socket));
  constructor(
    private readonly call: (
      name: VideoToolName,
      input: unknown,
      signal: AbortSignal,
    ) => Promise<unknown>,
  ) {}
  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.address, () => {
        this.server.off('error', reject);
        resolve();
      });
    });
  }
  private attach(socket: Socket) {
    this.clients.add(socket);
    socket.on('error', () => socket.destroy());
    const requests = new Set<AbortController>();
    const disconnect = () => {
      if (this.active === socket) this.active = undefined;
      for (const request of requests) request.abort();
      requests.clear();
    };
    socket.once('end', disconnect);
    socket.once('close', () => {
      disconnect();
      this.clients.delete(socket);
    });
    socket.setTimeout(5000, () => socket.destroy());
    receiveLines(socket, (value) => {
      if (socket.destroyed) return;
      if (this.active !== socket) {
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
        socket.write('{"ready":true}\n');
        return;
      }
      const { id, name, input } = callSchema.parse(value);
      const request = new AbortController();
      requests.add(request);
      const respond = async () => {
        try {
          const result = await this.call(
            name,
            VideoToolSchemas[name].input.parse(input),
            request.signal,
          );
          const output = VideoToolSchemas[name].output.parse(result);
          if (!socket.destroyed) socket.write(JSON.stringify({ id, output }) + '\n');
        } catch (error) {
          if (!socket.destroyed)
            socket.write(
              JSON.stringify({
                id,
                error: error instanceof Error ? error.message : '工具调用失败',
              }) + '\n',
            );
        } finally {
          requests.delete(request);
        }
      };
      void respond().catch(() => socket.destroy());
    });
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
      rmSync(this.directory, { recursive: true, force: true });
    }
  }
}
