import { createConnection, type Socket } from 'node:net';
import { once } from 'node:events';
import { it, expect } from 'vitest';
import { ToolBridgeServer } from '../../main/agent/acp/tool-bridge-server.js';
import { receiveLines } from '../socket-lines.js';

it('错误令牌和重放连接均拒绝，已认证连接仅接受契约参数', async () => {
  let calls = 0;
  const bridge = new ToolBridgeServer(async (name, input) => {
    calls++;
    expect(name).toBe('inspect_work');
    expect(input).toEqual({ templateLimit: 5, includeAssets: true });
    return { provenance: [] };
  });
  const sockets: Socket[] = [];
  const connect = async (token: string) => {
    const s = createConnection(bridge.address);
    sockets.push(s);
    s.on('error', () => {});
    await once(s, 'connect');
    s.write(JSON.stringify({ token }) + '\n');
    return s;
  };
  try {
    await bridge.listen();
    const unauthorized = await connect('invalid');
    await once(unauthorized, 'close');
    const active = await connect(bridge.token);
    const received: unknown[] = [];
    receiveLines(active, (value) => received.push(value));
    const request = async (msg: unknown) => {
      const next = once(active, 'data');
      active.write(JSON.stringify(msg) + '\n');
      await next;
    };
    await once(active, 'data');
    expect(received.shift()).toEqual({ ready: true });
    const duplicate = await connect(bridge.token);
    await once(duplicate, 'close');
    await request({ id: 'invalid', name: 'inspect_work', input: { clipId: ' ' } });
    expect(received.shift()).toMatchObject({
      id: 'invalid',
      error: expect.stringContaining('参数校验失败'),
    });
    expect(calls).toBe(0);
    await request({ id: 'valid', name: 'inspect_work', input: { unexpected: true } });
    expect(received.shift()).toEqual({ id: 'valid', output: { provenance: [] } });
    expect(calls).toBe(1);
  } finally {
    for (const s of sockets) s.destroy();
    await bridge.close();
  }
});
