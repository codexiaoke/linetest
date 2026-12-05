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
/** 只接受当前会话随机令牌的一条长连接；鉴权成功立即消耗令牌，关闭时使全部挂起连接失效。 */
export class ToolBridgeServer {
  readonly token = randomBytes(32).toString('hex');
  private readonly directory =
    process.platform === 'win32' ? undefined : mkdtempSync(join(tmpdir(), 'lt-'));
  readonly address = this.directory
    ? join(this.directory, 'bridge.sock')
    : '\\\\.\\pipe\\linetest-' + randomUUID();
  private readonly clients = new Set<Socket>();
  private consumed = false;
  private readonly expiresAt = performance.now() + 120_000;
  private readonly server = createServer((socket) => this.attach(socket));
  constructor(private readonly call: (name: VideoToolName, input: unknown) => Promise<unknown>) {}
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
    socket.once('close', () => this.clients.delete(socket));
    let authenticated = false;
    socket.setTimeout(5000, () => socket.destroy());
    receiveLines(socket, (value) => {
      if (socket.destroyed) return;
      if (!authenticated) {
        if (
          this.consumed ||
          performance.now() >= this.expiresAt ||
          !z.strictObject({ token: z.literal(this.token) }).safeParse(value).success
        ) {
          socket.destroy();
          return;
        }
        this.consumed = true;
        authenticated = true;
        socket.setTimeout(0);
        socket.write('{"ready":true}\n');
        return;
      }
      const { id, name, input } = callSchema.parse(value);
      const respond = async () => {
        try {
          const result = await this.call(name, VideoToolSchemas[name].input.parse(input));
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
        }
      };
      void respond().catch(() => socket.destroy());
    });
  }
  async close() {
    this.consumed = true;
    for (const socket of this.clients) socket.destroy();
    if (this.server.listening)
      await new Promise<void>((resolve, reject) =>
        this.server.close((error) => (error ? reject(error) : resolve())),
      );
    if (this.directory) rmSync(this.directory, { recursive: true, force: true });
  }
}
