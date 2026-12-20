import { Socket } from 'node:net';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { expect, it, vi } from 'vitest';
import { SteerTransport } from '../steer-transport.js';

it('只在对应的 MCP 结果写出后确认送达，取消、断管和协议错误都退还插话', async () => {
  const socket = new Socket();
  const write = vi.spyOn(socket, 'write').mockReturnValue(true);
  const send = vi.spyOn(StdioServerTransport.prototype, 'send').mockResolvedValue();
  const transport = new SteerTransport(socket);
  const result = { id: 1, jsonrpc: '2.0' as const, result: { content: [] } };
  const controller = new AbortController();
  try {
    transport.track(1, '甲', controller.signal);
    await transport.send({ ...result, id: 2 });
    expect(write).not.toHaveBeenCalled();
    await transport.send(result);
    expect(write).toHaveBeenLastCalledWith('{"delivered":"甲"}\n');
    transport.track(1, '乙', controller.signal);
    send.mockRejectedValueOnce(new Error('断管'));
    await expect(transport.send(result)).rejects.toThrow('断管');
    expect(write).toHaveBeenLastCalledWith('{"cancel":"乙"}\n');
    transport.track(1, '丙', controller.signal);
    await transport.send({ jsonrpc: '2.0', id: 1, error: { code: -32603, message: '编码失败' } });
    expect(write).toHaveBeenLastCalledWith('{"cancel":"丙"}\n');
    transport.track(1, '丁', controller.signal);
    controller.abort();
    await transport.send(result);
    expect(write).toHaveBeenLastCalledWith('{"cancel":"丁"}\n');
    expect(write).toHaveBeenCalledTimes(4);
  } finally {
    vi.restoreAllMocks();
    socket.destroy();
  }
});
