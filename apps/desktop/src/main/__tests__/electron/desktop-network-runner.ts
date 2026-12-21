import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import { app, session } from 'electron';
import { createDesktopNetwork } from '../../app/desktop-network.js';
import { BUILTIN_DIRECTOR_PARTITION } from '../../agent/builtin/worker-host.js';

const requests: IncomingMessage[] = [];
const proxy = createServer((req, res) => {
  requests.push(req);
  if (req.url?.endsWith('/redirect')) {
    res.writeHead(302, { Location: '/model' }).end();
  } else if (req.url?.endsWith('/complete')) {
    res.writeHead(416, { 'Content-Range': 'bytes */5' }).end();
  } else if (req.url?.endsWith('/model')) {
    res.writeHead(206, { 'Content-Range': 'bytes 2-4/5' }).end('abc');
  } else {
    res.end('ok');
  }
});

async function run() {
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const address = proxy.address();
  assert(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port;
  const network = await createDesktopNetwork(true);
  const services = session.fromPartition('linetest-services');
  const director = session.fromPartition(BUILTIN_DIRECTOR_PARTITION);
  assert(!services.isPersistent() && services !== director);

  // 仅给两个内存分区指定本地代理。收到绝对地址即可区分代理请求和直连请求。
  for (const partition of [services, director]) {
    await partition.setProxy({
      mode: 'fixed_servers',
      proxyRules: url,
      proxyBypassRules: '<-loopback>',
    });
  }
  await services.cookies.set({ url, name: 'private', value: 'test' });
  for (const send of [network.pluginFetch, network.updateFetch, network.webTransport.fetch]) {
    const response = await send(new URL('/service', url), {
      headers: { Authorization: 'Bearer test' },
    });
    assert.equal(await response.text(), 'ok');
    assert.equal(requests.at(-1)?.url, url + '/service');
    assert.equal(requests.at(-1)?.headers.cookie, undefined);
    assert.equal(requests.at(-1)?.headers.authorization, 'Bearer test');
  }
  await assert.rejects(network.pluginFetch(url + '/redirect', { redirect: 'error' }));
  const redirect = await network.localModelsFetch(url + '/redirect', { redirect: 'manual' });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), url + '/model');
  assert.equal(requests.at(-1)?.url, url + '/redirect');
  const response = await network.localModelsFetch(url + '/model', {
    redirect: 'manual',
    headers: { Range: 'bytes=2-', 'Accept-Encoding': 'identity' },
  });
  assert.equal(requests.at(-1)?.headers.range, 'bytes=2-');
  assert.equal(requests.at(-1)?.headers['accept-encoding'], 'identity');
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 2-4/5');
  assert.equal(await response.text(), 'abc');
  const complete = await network.localModelsFetch(url + '/complete', { redirect: 'manual' });
  assert.equal(complete.status, 416);
  assert.equal(complete.headers.get('content-range'), 'bytes */5');
  const aborted = AbortSignal.abort();
  await assert.rejects(network.localModelsFetch(url + '/model', { signal: aborted }), {
    name: 'AbortError',
  });
  assert.equal(requests.at(-1)?.url, url + '/complete');
  await network.setSystemProxy(false);
  assert.equal(await director.resolveProxy(url), 'DIRECT');
  assert.equal(await (await network.updateFetch(url + '/direct')).text(), 'ok');
  assert.equal(requests.at(-1)?.url, '/direct');
}

app.setPath('userData', process.cwd());
app
  .whenReady()
  .then(run)
  .finally(() => {
    proxy.closeAllConnections();
    proxy.close();
  })
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
