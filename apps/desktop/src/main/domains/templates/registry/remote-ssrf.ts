import { lookup } from 'node:dns/promises';
import { get, type RequestOptions } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { BlockList, isIP } from 'node:net';
import { addAbortSignal } from 'node:stream';
import { awaitWithAbort } from '../../../infra/abort.js';

export type RemoteDnsResolve = (
  hostname: string,
) => Promise<readonly { readonly address: string; readonly family: number }[]>;

const blocked = new BlockList();
const routableV6 = new BlockList();
routableV6.addSubnet('2000::', 3, 'ipv6');
routableV6.addSubnet('64:ff9b::', 96, 'ipv6');
routableV6.addSubnet('::ffff:0:0', 96, 'ipv6');
blocked.addSubnet('2001::', 32, 'ipv6');
blocked.addSubnet('2001:db8::', 32, 'ipv6');
blocked.addSubnet('3fff::', 20, 'ipv6');

const RESERVED_V4 = [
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
] as const;

for (const cidr of RESERVED_V4) {
  const [ip = '', bits] = cidr.split('/');
  const hex = Buffer.from(ip.split('.').map(Number)).toString('hex');
  const words = hex.slice(0, 4) + ':' + hex.slice(4);
  blocked.addSubnet(ip, Number(bits));
  blocked.addSubnet('64:ff9b::' + words, 96 + Number(bits), 'ipv6');
  blocked.addSubnet('2002:' + words + '::', 16 + Number(bits), 'ipv6');
}

/** 核验解析出的每个 IP 均为公网可路由地址，阻断私网、环回、文档测试网与映射隧道地址。 */
export function assertPublicIp(address: string, family: number): void {
  if (address.includes('%') || isIP(address) !== family || (family !== 4 && family !== 6)) {
    throw new Error('远端地址解析无效');
  }
  if (
    (family === 6 && !routableV6.check(address, 'ipv6')) ||
    blocked.check(address, family === 4 ? 'ipv4' : 'ipv6')
  ) {
    throw new Error('远端模板清单禁止指向内网或保留地址');
  }
}

function bareHost(url: URL): string {
  return url.hostname.replace(/^\[|\]$/gu, '');
}

/** 校验远端模板清单地址必须是无凭据的公开 HTTPS 域名或公网 IP。 */
export function parsePublicManifestUrl(raw: string): URL {
  if (!/^https:\/\//i.test(raw) || /\p{Cc}/u.test(raw)) {
    throw new Error('远端模板清单需要公开的 HTTPS 地址');
  }
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('远端模板清单需要公开的 HTTPS 地址');
  }
  const trimmed = url.hostname.replace(/\.+$/u, '');
  const unbracketed = trimmed.replace(/^\[|\]$/gu, '');
  const literal = isIP(unbracketed);
  if (literal) {
    assertPublicIp(unbracketed, literal);
  } else if (
    !unbracketed.includes('.') ||
    /(^|\.)(?:localhost|local|internal|lan|corp|home|arpa)$/iu.test(unbracketed)
  ) {
    throw new Error('远端模板清单需要公开的 HTTPS 地址');
  }
  url.hostname = new URL('https://' + trimmed).hostname;
  url.hash = '';
  const normalized = bareHost(url);
  const normalizedIp = isIP(normalized);
  if (normalizedIp) assertPublicIp(normalized, normalizedIp);
  return url;
}

function defaultResolve(hostname: string) {
  return lookup(hostname, { all: true, verbatim: true });
}

/** 预解析全部 DNS 记录并逐一核验公网边界，再返回固定 IP 供连接阶段复用。 */
export async function resolvePinnedHost(
  url: URL,
  signal: AbortSignal,
  resolve: RemoteDnsResolve = defaultResolve,
): Promise<{ readonly hostname: string; readonly address: string; readonly family: number }> {
  signal.throwIfAborted();
  const hostname = bareHost(url);
  const literal = isIP(hostname);
  const records = literal
    ? [{ address: hostname, family: literal }]
    : await awaitWithAbort(resolve(hostname), signal);
  if (!records[0]) throw new Error('远端模板清单域名解析失败');
  for (const record of records) assertPublicIp(record.address, record.family);
  return { hostname, address: records[0].address, family: records[0].family };
}

function httpsGet(options: RequestOptions): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    get(options, resolve).once('error', reject);
  });
}

/** 以 DNS 预解析 + IP 固定方式直抓公开 HTTPS 清单，禁用重定向与连接池复用以防重绑定。 */
export async function fetchPinnedManifestText(input: {
  readonly url: URL;
  readonly maxBytes: number;
  readonly signal: AbortSignal;
  readonly resolve?: RemoteDnsResolve;
}): Promise<string> {
  const { url, maxBytes, signal, resolve } = input;
  const { hostname, address, family } = await resolvePinnedHost(url, signal, resolve);
  const port = url.port ? Number(url.port) : 443;
  const response = await awaitWithAbort(
    httpsGet({
      hostname,
      port,
      path: url.pathname + url.search,
      method: 'GET',
      agent: false,
      family,
      signal,
      servername: isIP(hostname) ? '' : hostname,
      rejectUnauthorized: true,
      headers: { Accept: 'application/json', 'Accept-Encoding': 'identity' },
      lookup: (_name, opts, done) => {
        if (opts.all) done(null, [{ address, family }]);
        else done(null, address, family);
      },
    }),
    signal,
  );
  try {
    const status = response.statusCode ?? 0;
    if (status < 200 || status >= 300) throw new Error('远端模板清单响应无效');
    const encoding = response.headers['content-encoding'];
    if (encoding && encoding !== 'identity') throw new Error('不支持压缩的远端清单响应');
    if (Number(response.headers['content-length']) > maxBytes) throw new Error('远端模板清单过大');
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0;
    let text = '';
    for await (const chunk of addAbortSignal(signal, response)) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buf.byteLength;
      if (bytes > maxBytes) throw new Error('远端模板清单过大');
      text += decoder.decode(buf, { stream: true });
    }
    signal.throwIfAborted();
    return text + decoder.decode();
  } finally {
    response.destroy();
  }
}
