import { Readable } from 'node:stream';

/** 主进程启动时配置此内存分区。所有按需模型下载都复用它，切换代理后无需重建下载器。 */
export const DESKTOP_SERVICES_PARTITION = 'linetest-services';

/** 下载器自行校验每一跳。Electron fetch 的 manual 模式会直接拒绝跳转，须从原生事件取回地址。 */
export const fetchDesktopModel: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const { net } = await import('electron');
  const { signal } = request;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const client = net.request({
      partition: DESKTOP_SERVICES_PARTITION,
      url: request.url,
      headers: Object.fromEntries(request.headers),
      credentials: 'omit',
      redirect: 'manual',
    });
    const abort = () => {
      reject(signal.reason);
      client.abort();
    };
    signal.addEventListener('abort', abort, { once: true });
    client.once('close', () => signal.removeEventListener('abort', abort));
    client.once('error', reject);
    client.once('redirect', (status, _method, location) => {
      // 不调用 followRedirect，让 Chromium 终止旧请求，交给下载器重新验证 HTTPS、凭据与次数。
      resolve(new Response(null, { status, headers: { location } }));
    });
    client.once('response', (response) => {
      try {
        const status = response.statusCode;
        const headers = new Headers();
        for (const [key, value] of Object.entries(response.headers)) {
          if (value !== undefined) headers.set(key, String(value));
        }
        // 仅成功的下载需要正文。流式转换保留背压，避免大模型整包驻留内存。
        if (status !== 200 && status !== 206) {
          resolve(new Response(null, { status, headers }));
          client.abort();
          return;
        }
        if (!(response instanceof Readable)) throw new Error('无法读取模型下载流');
        response.once('close', () => {
          if (!response.readableEnded) client.abort();
        });
        // 默认水位以块计数，不沿用 Node 流按字节设置的水位。
        const body = Readable.toWeb(response, { strategy: { highWaterMark: 1 } });
        resolve(new Response(body, { status, headers }));
      } catch (error) {
        reject(error);
        client.abort();
      }
    });
    client.end();
  });
};
