import type { Socket } from 'node:net';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';

type WireMessage = Parameters<StdioServerTransport['send']>[0];

/** 宿主套接字写完只代表桥收到了结果。MCP 仍可能因取消、编码错误或断管而没有交给导演。 */
export class SteerTransport extends StdioServerTransport {
  private readonly receipts = new Map<string | number, (delivered: boolean) => void>();

  constructor(private readonly socket: Socket) {
    super();
  }

  track(requestId: string | number, callId: string, signal: AbortSignal) {
    const cancel = () => settle(false);
    const settle = (delivered: boolean) => {
      if (!this.receipts.delete(requestId)) return;
      signal.removeEventListener('abort', cancel);
      const message = delivered ? { delivered: callId } : { cancel: callId };
      if (!this.socket.destroyed) this.socket.write(JSON.stringify(message) + '\n');
    };
    this.receipts.set(requestId, settle);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
  }

  override async send(message: WireMessage) {
    const settle =
      'id' in message && message.id != null ? this.receipts.get(message.id) : undefined;
    try {
      await super.send(message);
      settle?.('result' in message);
    } catch (error) {
      settle?.(false);
      throw error;
    }
  }
}
