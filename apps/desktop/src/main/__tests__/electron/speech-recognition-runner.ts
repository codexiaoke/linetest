import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, ipcMain } from 'electron';
import { AppConfigStore } from '../../infra/config/config-store.js';
import { WorkbenchHostController } from '../../workbench/workbench-controller.js';

app.setPath('userData', process.cwd());

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  return 'http://127.0.0.1:' + address.port;
}

async function run() {
  const config = new AppConfigStore(join(process.cwd(), 'config'));
  const host = new WorkbenchHostController({ config });
  const key = 'synthetic-recognition-key';
  const requests: {
    url: string | undefined;
    method: string | undefined;
    auth: string | undefined;
    bytes: number;
  }[] = [];
  const otherKeys: (string | undefined)[] = [];
  const other = createServer((req, res) => {
    otherKeys.push(req.headers.authorization);
    res.writeHead(401).end('private-response-body');
  });
  const destination = await listen(other);
  let status = 200;
  const service = createServer((req, res) => {
    const call = { url: req.url, method: req.method, auth: req.headers.authorization, bytes: 0 };
    requests.push(call);
    req.on('data', (chunk: Buffer) => {
      call.bytes += chunk.length;
    });
    req.on('end', () => {
      if (status === 0) return req.socket.destroy();
      if (status === 307) res.setHeader('Location', destination + '/redirect');
      res.writeHead(status).end('private-response-body');
    });
  });
  const origin = await listen(service);
  const win = new BrowserWindow({
    show: false,
    width: 1240,
    height: 880,
    webPreferences: {
      preload: join(process.cwd(), 'preload/index.cjs'),
      backgroundThrottling: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  ipcMain.handle('workbench:snapshot', () => host.getSnapshot());
  ipcMain.handle('workbench:dispatch', (_, request: unknown) => host.dispatch(request));
  const unsubscribe = host.subscribe((snapshot) =>
    win.webContents.send('workbench:changed', snapshot),
  );
  const dom = (code: string) => win.webContents.executeJavaScript(code);
  async function wait(condition: string) {
    for (let i = 0; i < 200; i++) {
      if (await dom('Boolean(' + condition + ')')) return;
      await delay(25);
    }
    throw new Error('等待页面超时 ' + condition);
  }
  async function click(label: string) {
    const button = `[...document.querySelectorAll('button')].find(b=>b.innerText.trim()===${JSON.stringify(label)} || b.querySelector(':scope > span')?.textContent===${JSON.stringify(label)})`;
    await wait(button + '?.disabled===false');
    await dom(button + '.click()');
  }
  const field = (name: string) => `document.querySelector('input[name="${name}"]')`;
  async function edit(name: string, value: string) {
    await wait(field(name) + '?.offsetWidth > 0');
    await dom(`(()=>{
      const el=${field(name)};
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)});
      el.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
  }
  const visible = (message: string) =>
    wait(`document.body.innerText.includes(${JSON.stringify(message)})`);
  try {
    await win.loadFile(join(process.cwd(), 'renderer/renderer/index.html'));
    await click('设置');
    await click('扩展能力');
    await visible('语音转字幕对齐 已移至「语音识别」');
    await click('前往语音识别');
    await visible('把说话变成文字');
    const advanced = '高级 / 开发者本地 MCP 接入';
    await click(advanced);
    await click('本地 MCP 服务（开发者）');
    await wait(field('command') + '?.offsetWidth > 0');
    await click(advanced);
    await wait(field('command') + '?.offsetWidth===0');
    await click('保存');
    await visible('已保存');
    assert.equal(config.read().speechRecognition.driver, 'mcp');
    await click('云端语音识别');
    await wait(field('baseUrl') + '?.offsetWidth===0');
    await click('高级设置');
    await edit('baseUrl', origin + '/v1/');
    await edit('asrModel', 'synthetic-model');
    await edit('apiKey', key);
    await click('保存');
    await wait(field('apiKey') + '?.placeholder==="已保存，留空继续使用"');
    await wait(field('apiKey') + '.value===""');
    assert.equal(config.read().speechRecognition.driver, 'openai_plugin');
    assert.deepEqual(config.read().plugins.openai_speech, {
      enabled: true,
      settings: { apiKey: key, baseUrl: origin + '/v1/', asrModel: 'synthetic-model' },
    });
    assert.equal(JSON.stringify(host.getSnapshot()).includes(key), false);
    assert.equal(requests.length, 0);
    for (const [code, message] of [
      [200, '连接成功'],
      [401, 'Key 无效或没有权限，请检查后重新填写'],
      [503, '服务暂时不可用（错误码 503），请稍后再试'],
      [403, 'Key 无效或没有权限，请检查后重新填写'],
      [307, '服务暂时不可用（错误码 307），请稍后再试'],
      [0, '连不上服务，请检查网络或服务地址'],
    ] as const) {
      status = code;
      await click('测试连接');
      await visible(message);
      assert.equal(await dom('document.body.innerText.includes("private-response-body")'), false);
      assert.equal(JSON.stringify(host.getSnapshot()).includes('private-response-body'), false);
    }
    assert.equal(requests.length, 6);
    for (const request of requests)
      assert.deepEqual(request, {
        url: '/v1/models',
        method: 'GET',
        auth: 'Bearer ' + key,
        bytes: 0,
      });
    assert.deepEqual(otherKeys, []);
    await edit('baseUrl', origin + '/v2');
    await click('保存');
    await visible('已保存');
    assert.equal(config.read().plugins.openai_speech?.settings.apiKey, key);
    await edit('baseUrl', destination + '/v1');
    await click('保存');
    await visible('已保存。服务地址变了，请重新填写 Key');
    assert.equal(config.read().plugins.openai_speech?.settings.apiKey, undefined);
    assert.equal(await dom(field('apiKey') + '.placeholder'), '粘贴 API Key');
    await click('测试连接');
    await visible('Key 无效或没有权限，请检查后重新填写');
    assert.deepEqual(otherKeys, [undefined]);
  } finally {
    unsubscribe();
    win.destroy();
    for (const server of [service, other]) {
      server.close();
      server.closeAllConnections();
    }
    await host.close();
  }
}

app.on('window-all-closed', () => {});
app
  .whenReady()
  .then(run)
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
