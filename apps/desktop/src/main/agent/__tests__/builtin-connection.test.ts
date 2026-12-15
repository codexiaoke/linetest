import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { bindBuiltinConfig, builtinFiles } from '../builtin/builtin-director.js';
import { testBuiltinConnection } from '../builtin/builtin-connection.js';

it('随包探针使用厂商最小输出上限，401 脱敏并在 20 秒回收超时进程', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lt-native-probe-'));
  // Pi 根据 sk- 前缀区分 OpenAI API Key 与订阅令牌，夹具须走真实 Key 的请求路径。
  const key = 'sk-synthetic-probe-key';
  const requests: { path: string | undefined; auth: string | undefined; body: string }[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests.push({
      path: req.url,
      auth: req.headers.authorization,
      body: Buffer.concat(chunks).toString(),
    });
    if (requests.length === 1) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(
        'data: ' +
          JSON.stringify({
            choices: [{ index: 0, delta: { content: '好' }, finish_reason: 'length' }],
          }) +
          '\n\ndata: [DONE]\n\n',
      );
    } else if (requests.length === 2 || req.url === '/responses') {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: '凭据无效 ' + key } }));
    }
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('本机测试服务未启动');
    execFileSync(process.execPath, [
      fileURLToPath(new URL('../../../../../../scripts/bundle-acp-adapters.mjs', import.meta.url)),
      root,
    ]);
    const files = builtinFiles(join(root, 'acp-adapters'));
    if (!files) throw new Error('测试包缺失');
    // 仅在临时探针入口把厂商 SDK 的 HTTPS 发件地址映射到假服务，真实请求构造、鉴权、解析都照常执行。
    const actual = join(root, 'builtin-agent', 'actual-probe.mjs');
    renameSync(files.probe, actual);
    writeFileSync(
      files.probe,
      `const send=globalThis.fetch;
      globalThis.fetch=(url,init)=>{
        const paths = new Map([
          ['https://api.deepseek.com/chat/completions','/chat/completions'],
          ['https://api.openai.com/v1/responses','/responses'],
        ]);
        const path = paths.get(String(url));
        if(!path) throw new Error('意外请求地址');
        return send('http://127.0.0.1:${address.port}'+path,init);
      };
      await import('./actual-probe.mjs');`,
    );
    const config = { provider: 'deepseek', model: 'deepseek-v4-pro', apiKey: key };
    await testBuiltinConnection(config, files);
    const unauthorized = testBuiltinConnection(config, files);
    await expect(unauthorized).rejects.toThrow(/401.*已隐藏/);
    await expect(unauthorized).rejects.not.toThrow(key);
    await expect(testBuiltinConnection(config, files)).rejects.toThrow('超时');
    expect(requests).toHaveLength(3);
    for (const request of requests) {
      expect(request.path).toBe('/chat/completions');
      expect(request.auth).toBe('Bearer ' + key);
      expect(JSON.parse(request.body)).toMatchObject({
        model: config.model,
        max_tokens: 1,
        messages: [{ role: 'user', content: 'Hi' }],
      });
      expect(request.body).not.toContain(key);
    }
    const openai = { provider: 'openai', model: 'gpt-4.1-mini', apiKey: key };
    await expect(testBuiltinConnection(openai, files)).rejects.toThrow(/401.*已隐藏/);
    const responseRequest = requests.at(-1);
    expect(responseRequest?.path).toBe('/responses');
    expect(responseRequest?.auth).toBe('Bearer ' + key);
    expect(JSON.parse(responseRequest?.body ?? '{}')).toMatchObject({
      model: openai.model,
      max_output_tokens: 16,
    });
    for (const invalid of [
      { ...openai, apiKey: 'synthetic-subscription-token' },
      {
        provider: 'anthropic',
        model: files.catalog.providers.find((p) => p.id === 'anthropic')?.models[0]?.id ?? '',
        apiKey: 'sk-ant-oat-synthetic',
      },
    ]) {
      expect(() => bindBuiltinConfig(invalid, undefined, files.catalog)).toThrow('API Key');
      await expect(testBuiltinConnection(invalid, files)).rejects.toThrow('API Key');
    }
    expect(requests).toHaveLength(4);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
}, 45_000);
