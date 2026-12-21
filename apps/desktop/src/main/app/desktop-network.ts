import { Readable } from 'node:stream';
import { net, session, type Session } from 'electron';
import { BUILTIN_DIRECTOR_PARTITION } from '../agent/builtin/worker-host.js';

/** 下载器自行校验每一跳。Electron fetch 的 manual 模式会直接拒绝跳转，须从原生事件取回地址。 */
function modelDownload(network: Session, request: Request): Promise<Response> {
  const { signal } = request;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const client = net.request({
      session: network,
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
}

/** 宿主服务和内置导演使用各自的内存分区，不读写工作台的 Cookie、缓存或系统设置。 */
export async function createDesktopNetwork(useSystemProxy: boolean) {
  const services = session.fromPartition('linetest-services', { cache: false });
  const director = session.fromPartition(BUILTIN_DIRECTOR_PARTITION);
  async function setSystemProxy(enabled: boolean) {
    const mode = enabled ? 'system' : 'direct';
    for (const network of [services, director]) {
      await network.setProxy({ mode });
      // 关闭旧连接池，防止后续请求复用切换前的线路。
      await network.closeAllConnections();
    }
  }
  await setSystemProxy(useSystemProxy);
  const fetchService: typeof fetch = (input, init) =>
    services.fetch(input instanceof URL ? input.href : input, { ...init, credentials: 'omit' });
  const localModelsFetch: typeof fetch = async (input, init) =>
    modelDownload(services, new Request(input, init));
  return {
    setSystemProxy,
    pluginFetch: fetchService,
    updateFetch: fetchService,
    localModelsFetch,
    // 只接管 DeepSeek 接口，网页直抓仍使用固定 DNS 解析结果的 HTTPS 传输。
    webTransport: { fetch: fetchService },
  };
}
