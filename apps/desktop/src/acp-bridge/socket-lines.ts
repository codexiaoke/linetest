import type { Socket } from 'node:net';
/** Socket 双向以换行分帧。按字节限制未完成帧，避免半包、多包或断线引起消息串接。 */
export function receiveLines(socket: Socket, receive: (value: unknown) => void) {
  let parts: Buffer[] = [],
    size = 0;
  socket.on('data', (chunk: Buffer) => {
    try {
      let offset = 0;
      while (offset < chunk.length) {
        const end = chunk.indexOf(10, offset);
        const part = chunk.subarray(offset, end < 0 ? chunk.length : end);
        size += part.length;
        if (size > 32 * 1024 * 1024) throw new Error('工具桥消息过大');
        parts.push(part);
        if (end < 0) return;
        const value: unknown = JSON.parse(Buffer.concat(parts, size).toString('utf8'));
        size = 0;
        parts = [];
        receive(value);
        offset = end + 1;
      }
    } catch {
      socket.destroy(new Error('工具桥协议错误'));
    }
  });
}
