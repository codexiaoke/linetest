import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import type { RequestOptions } from 'node:https';
import { SafeHttpsUrlSchema } from '@linetest/contracts';
import { awaitWithAbort } from '../../infra/abort.js';
import type { WebTransport } from './types.js';

const blocked = new BlockList();
const routableV6 = new BlockList();
/** Clash / Mihomo / Surge 等桌面 TUN Fake-IP 代理使用的 RFC 2544 虚拟段。 */
const tunFakeIpV4 = new BlockList();
tunFakeIpV4.addSubnet('198.18.0.0', 15, 'ipv4');
routableV6.addSubnet('2000::', 3, 'ipv6');
routableV6.addSubnet('64:ff9b::', 96, 'ipv6');
routableV6.addSubnet('::ffff:0:0', 96, 'ipv6');
blocked.addSubnet('2001::', 32, 'ipv6');
blocked.addSubnet('2001:db8::', 32, 'ipv6');
blocked.addSubnet('3fff::', 20, 'ipv6');

// BlockList 自动将 IPv4 规则用于 IPv4-mapped IPv6。NAT64 和 6to4 的 IPv4
// 分别从第 96 和第 16 位开始，展开相同前缀，避免依赖 IPv6 的文本写法。
const reservedV4 = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
];
for (const cidr of reservedV4) {
  const [ip = '', bits] = cidr.split('/');
  const hex = Buffer.from(ip.split('.').map(Number)).toString('hex');
  const words = hex.slice(0, 4) + ':' + hex.slice(4);
  blocked.addSubnet(ip, Number(bits));
  blocked.addSubnet('64:ff9b::' + words, 96 + Number(bits), 'ipv6');
  blocked.addSubnet('2002:' + words + '::', 16 + Number(bits), 'ipv6');
}

function checkAddress(address: string, family: number) {
  if (address.includes('%') || isIP(address) !== family || (family !== 4 && family !== 6))
    throw new Error('网页地址解析无效');
  if (
    (family === 6 && !routableV6.check(address, 'ipv6')) ||
    blocked.check(address, family === 4 ? 'ipv4' : 'ipv6')
  )
    throw new Error('禁止访问内网或保留地址');
}

function hostnameOf(url: URL) {
  return url.hostname.replace(/^\[|\]$/gu, '');
}

/** 两条抓取路径共享的静态校验，先让 URL 解析器规范化数字 IP 与域名。 */
export function publicUrl(value: string): URL {
  if (!SafeHttpsUrlSchema.safeParse(value).success || /\p{Cc}/u.test(value))
    throw new Error('仅支持不含账号和密码的 HTTPS 网页');
  const url = new URL(value);
  if (url.port) throw new Error('仅允许访问 HTTPS 默认端口 443');
  const host = url.hostname.replace(/\.+$/u, '');
  if (!host || /(^|\.)(localhost|local|internal|arpa)$/iu.test(host))
    throw new Error('禁止访问本地域名');
  // 重新解析去尾点的主机，防止非常规数字写法在后续连接时才被解释为 IP。
  url.hostname = new URL('https://' + host).hostname;
  url.hash = '';
  const name = hostnameOf(url);
  const family = isIP(name);
  if (family) checkAddress(name, family);
  return url;
}

function resolveAll(hostname: string) {
  return lookup(hostname, { all: true, verbatim: true });
}

function isTunFakeIpRecord(record: { address: string; family: number }): boolean {
  return (
    record.family === 4 &&
    !record.address.includes('%') &&
    isIP(record.address) === 4 &&
    tunFakeIpV4.check(record.address, 'ipv4')
  );
}

/** 每跳独立解析并检查全部记录。禁用连接池复用，TLS 仍对原域名验签。 */
export async function pinnedOptions(
  url: URL,
  signal: AbortSignal,
  resolve: WebTransport['resolve'] = resolveAll,
): Promise<RequestOptions> {
  signal.throwIfAborted();
  const hostname = hostnameOf(url);
  const literal = isIP(hostname);
  const records = literal
    ? [{ address: hostname, family: literal }]
    : await awaitWithAbort(resolve(hostname), signal);
  if (!records[0]) throw new Error('未解析到网页地址');
  // 仅当合法公网域名经系统 DNS 解析的全部记录均落在 IPv4 198.18.0.0/15（桌面 TUN Fake-IP）时放行，
  // 字面 IP、混合 DNS、IPv6 映射写法及其他所有私网/保留段依然强制拒绝，且 TLS 保持原域名严格验签。
  if (literal || !records.every(isTunFakeIpRecord)) {
    for (const record of records) checkAddress(record.address, record.family);
  }
  const { address, family } = records[0];
  return {
    hostname,
    port: 443,
    path: url.pathname + url.search,
    method: 'GET',
    agent: false,
    family,
    signal,
    servername: literal ? '' : hostname,
    rejectUnauthorized: true,
    // 明确声明身份与 identity 编码，避免公网站点因缺 UA 返回 403 或默认下发 gzip 导致宿主拒收。
    headers: {
      'User-Agent': 'Linetest-WebResearch/1.0',
      Accept: 'text/html,text/markdown,text/plain;q=0.9,*/*;q=0.1',
      'Accept-Encoding': 'identity',
    },
    lookup: (_name, options, done) => {
      if (options.all) done(null, [{ address, family }]);
      else done(null, address, family);
    },
  };
}
