import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { DEFAULT_WORK_VISUAL_THEME } from '@linetest/contracts';
import { expect, it } from 'vitest';
import { html, svg } from './fixture.js';

it('纯 JS 工作线程冷启动时能先转译整批 TypeScript，再收紧执行环境', async () => {
  // 直接启动 .ts 入口会预热 Node 的转译器，掩盖发布构建中关闭 WebAssembly 过早的问题。
  const source = readFileSync(new URL('../scene-worker.ts', import.meta.url), 'utf8');
  const modules = createRequire(import.meta.url)
    .resolve.paths('@linetest/contracts')
    ?.find((path) => existsSync(join(path, '@linetest/contracts')));
  if (!modules) throw new Error('缺少工作区依赖');
  const root = mkdtempSync(join(tmpdir(), 'lt-cold-worker-'));
  const entry = join(root, 'worker.mjs');
  const common = {
    theme: DEFAULT_WORK_VISUAL_THEME,
    defaultDurationTicks: 60000,
    props: { title: '片头' },
  };
  let worker: Worker | undefined;
  try {
    symlinkSync(modules, join(root, 'node_modules'), 'junction');
    writeFileSync(entry, stripTypeScriptTypes(source, { mode: 'transform' }));
    worker = new Worker(entry, {
      env: {},
      execArgv: [],
      stderr: true,
      workerData: [
        { ...common, source: html, runtime: 'html' },
        { ...common, source: svg, runtime: 'svg' },
      ],
    });
    expect(await once(worker, 'message')).toEqual([[false, true]]);
  } finally {
    await worker?.terminate();
    rmSync(root, { recursive: true, force: true });
  }
});
