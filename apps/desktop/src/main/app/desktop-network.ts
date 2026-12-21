import { session } from 'electron';
import { BUILTIN_DIRECTOR_PARTITION } from '../agent/builtin/worker-host.js';
import { DESKTOP_SERVICES_PARTITION, fetchDesktopModel } from '../infra/download/index.js';

/** 宿主服务和内置导演使用各自的内存分区，不读写工作台的 Cookie、缓存或系统设置。 */
export async function createDesktopNetwork(useSystemProxy: boolean) {
  const services = session.fromPartition(DESKTOP_SERVICES_PARTITION, { cache: false });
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
  return {
    setSystemProxy,
    pluginFetch: fetchService,
    updateFetch: fetchService,
    localModelsFetch: fetchDesktopModel,
    // 只接管 DeepSeek 接口，网页直抓仍使用固定 DNS 解析结果的 HTTPS 传输。
    webTransport: { fetch: fetchService },
  };
}
