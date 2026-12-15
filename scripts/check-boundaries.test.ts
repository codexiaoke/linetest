import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { checkBoundaries } from './check-boundaries.ts';

let root: string;
function write(path: string, contents: string) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents, 'utf8');
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'linetest-boundaries-'));
  for (const name of ['contracts', 'core', 'plugin-sdk', 'scene-runtime', 'desktop']) {
    const group = name === 'desktop' ? 'apps' : 'packages';
    write(
      group + '/' + name + '/package.json',
      JSON.stringify({
        name: '@linetest/' + name,
        exports: {
          '.': './dist/index.js',
          ...(name === 'contracts' ? { './time': './dist/time.js' } : {}),
        },
        dependencies: { zod: '4', '@dagrejs/dagre': '3' },
      }),
    );
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('放行纯领域、公开子路径、合规渲染入口及桌面主进程系统依赖', () => {
  write(
    'packages/core/src/time.ts',
    "import type { Tick } from '@linetest/contracts/time'; export { local } from './local.js';",
  );
  write('packages/scene-runtime/src/graph.ts', "import dagre from '@dagrejs/dagre';");
  write('packages/contracts/src/file.ts', "import { z } from 'zod'; // import from 'electron'");
  write(
    'apps/desktop/src/renderer/pages/example/Page.tsx',
    "import '@linetest/scene-runtime'; import React from 'react';",
  );
  write(
    'apps/desktop/src/main/index.ts',
    "import { DatabaseSync } from 'node:sqlite'; import '@linetest/core';",
  );
  expect(checkBoundaries(root)).toEqual([]);
});

it.each([
  ['packages/contracts/src/time.ts', "import type { Core } from '@linetest/core';"],
  ['packages/core/src/clock.ts', "export * from '@linetest/scene-runtime';"],
  ['packages/plugin-sdk/src/index.ts', "import '@linetest/core';"],
  ['packages/scene-runtime/src/frame.ts', "import fs from 'node:fs/promises';"],
  ['packages/scene-runtime/src/frame.ts', "export { exec } from 'child_process';"],
  ['packages/scene-runtime/src/frame.ts', "import('electron/main');"],
  ['packages/scene-runtime/src/frame.ts', "import 'node:sqlite';"],
  ['packages/core/src/test.ts', "import { ipcMain } from 'electron';"],
  ['packages/core/src/test.ts', "import { useState } from 'react';"],
  ['packages/core/src/test.ts', "import { connect } from 'node:net';"],
  ['packages/core/src/test.ts', "import fs = require('fs');"],
  ['packages/core/src/test.ts', "type DB = import('node:sqlite').DatabaseSync;"],
  ['packages/core/src/test.ts', "const cp = require('node:child_process');"],
  ['packages/core/src/test.ts', "import '@linetest/contracts/src/time';"],
  ['packages/core/src/test.ts', "export { tick } from '../../contracts/src/time';"],
  ['packages/core/src/test.ts', "import '../node_modules/@linetest/contracts/dist/time.js';"],
  ['scripts/illegal.ts', "import '../packages/core/src/index.ts';"],
  ['apps/desktop/src/renderer/app/App.tsx', "import '@linetest/plugin-sdk';"],
  ['apps/desktop/src/renderer/app/App.tsx', "import '@linetest/core';"],
  ['apps/desktop/src/renderer/app/App.tsx', "import fs from 'node:fs';"],
  ['apps/desktop/src/renderer/app/App.tsx', "import 'electron';"],
  ['apps/desktop/src/renderer/app/App.tsx', "export * from '../../main/index.js';"],
  ['apps/desktop/src/renderer/pages/example/Page.tsx', "import('../../../acp-bridge/socket.js');"],
  ['apps/desktop/src/offscreen/render.ts', "import { api } from '../preload/index.js';"],
])('定位违规来源 %s %s', (file, source) => {
  write(file, '// 合成的门禁反例\n' + source);
  const errors = checkBoundaries(root);
  expect(errors).toHaveLength(1);
  expect(errors[0]).toContain(file + ':2');
});

const renderer = 'apps/desktop/src/renderer/';
it('入口、页内引用、功能桶、共享夹具与样式遵守分层', () => {
  for (const [file, source] of [
    ['index.ts', "import './app/DesktopApp'; import './shared/styles/theme.css'"],
    [
      'app/routes.ts',
      "import './guards'; import '../shared/ui'; export * from '../pages/workbench/index.tsx'",
    ],
    [
      'app/__tests__/router.test.ts',
      "import '../../pages/settings'; import '../../shared/testing/fixture'",
    ],
    [
      'pages/edit/Edit.tsx',
      "import './Toolbar'; import '../../shared/ui'; import '../../features/preview'; import '../../features/timeline/index.js'",
    ],
    [
      'features/preview/View.tsx',
      "import './stage/Canvas'; import './View.module.css'; import '../../shared/model/scene'",
    ],
    ['features/preview/View.module.css', '@import "../../shared/styles/tokens.css";'],
    ['shared/ui/Dialog.tsx', "import '../styles/primitives.module.css'; import './ErrorBanner'"],
  ] as const)
    write(renderer + file, source);
  expect(checkBoundaries(root)).toEqual([]);
});
it.each([
  'loose.ts',
  'misc/index.tsx',
  'renderer/Flat.tsx',
  'renderer/extra/loose.ts',
  'renderer/features/Loose.tsx',
  'renderer/pages/Loose.tsx',
])('拒绝无导入的游离源码 %s', (file) => {
  write('apps/desktop/src/' + file, 'export {};');
  expect(checkBoundaries(root)).toHaveLength(1);
});
it.each([
  ['index.ts', "import './features/preview'"],
  ['index.ts', "import './pages/settings'"],
  ['shared/ui/Dialog.tsx', "import '../../features/agent'"],
  ['shared/model/work.ts', "import '../../pages/edit'"],
  ['shared/ui/Dialog.tsx', "import '../../app/routes'"],
  ['features/preview/View.tsx', "import '../agent'"],
  ['features/preview/View.tsx', "import '../../pages/edit'"],
  ['features/preview/View.tsx', "import '../../app/routes'"],
  ['pages/edit/Edit.tsx', "import '../welcome'"],
  ['pages/edit/Edit.tsx', "import '../../app/routes'"],
  ['pages/edit/Edit.tsx', "import '../../features/agent/Card'"],
  ['pages/edit/Edit.tsx', "import '../../features/agent/Card.module.css'"],
  ['app/Main.tsx', "import '../features/preview'"],
  ['app/Main.tsx', "import '../pages/edit/page.css'"],
  ['app/Main.tsx', "import '../../offscreen/protocol'"],
  ['features/preview/View.module.css', '@import url("../agent/Card.css");'],
  [
    'shared/ui/Dialog.module.css',
    '.box { composes: card from "../../features/agent/Card.module.css"; }',
  ],
])('拒绝越层导入 %s %s', (file, source) => {
  write(renderer + file, source);
  expect(checkBoundaries(root)).toHaveLength(1);
});

it('主进程五层放行自上而下依赖与跨子域公开入口，拒绝逆向、平铺与穿透', () => {
  write('apps/desktop/src/main/infra/fs.ts', 'export const ok = true;');
  write(
    'apps/desktop/src/main/domains/work/internal.ts',
    "import { ok } from '../../infra/fs.js'; export const v = ok;",
  );
  write('apps/desktop/src/main/domains/work/index.ts', "export { v } from './internal.js';");
  write(
    'apps/desktop/src/main/agent/host.ts',
    "import { v } from '../domains/work/index.js'; export const a = v;",
  );
  write(
    'apps/desktop/src/main/workbench/controller.ts',
    "import { a } from '../agent/host.js'; export const c = a;",
  );
  write(
    'apps/desktop/src/main/app/bootstrap.ts',
    "import { c } from '../workbench/controller.js'; export const b = c;",
  );
  expect(checkBoundaries(root)).toEqual([]);

  write('apps/desktop/src/main/loose.ts', 'export const bad = 1;');
  write('apps/desktop/src/main/infra/bad.ts', "import { v } from '../domains/work/index.js';");
  write('apps/desktop/src/main/agent/deep.ts', "import { v } from '../domains/work/internal.js';");
  const errors = checkBoundaries(root);
  expect(errors.some((e) => e.includes('loose.ts'))).toBe(true);
  expect(errors.some((e) => e.includes('禁止逆向跨层依赖'))).toBe(true);
  expect(errors.some((e) => e.includes('必须通过其公开入口 index.ts'))).toBe(true);
});

it('检测运行时与类型循环依赖、目录过载和超大 CSS Module', () => {
  write('packages/core/src/a.ts', "import { b } from './b.js'; export const a = b;");
  write('packages/core/src/b.ts', "import { a } from './a.js'; export const b = a;");
  write('packages/contracts/src/x.ts', "import type { Y } from './y.js'; export type X = Y;");
  write('packages/contracts/src/y.ts', "import type { X } from './x.js'; export type Y = X;");
  for (let i = 0; i < 16; i += 1) {
    write(`packages/plugin-sdk/src/f${i}.ts`, `export const v${i} = ${i};`);
  }
  const bigCss = Array.from({ length: 351 }, (_, i) => `.c${i} { display: block; }`).join('\n');
  write('apps/desktop/src/renderer/shared/ui/Big.module.css', bigCss);

  const errors = checkBoundaries(root);
  expect(errors.some((e) => e.startsWith('cycle(runtime):'))).toBe(true);
  expect(errors.some((e) => e.startsWith('cycle(type):'))).toBe(true);
  expect(errors.some((e) => e.includes('目录直属业务源码过多'))).toBe(true);
  expect(errors.some((e) => e.includes('CSS Module 有效行数超限'))).toBe(true);
});

it('拦截 @linetest/plugin-sdk 公开 API 破坏性移除或未登记新增', () => {
  write('packages/plugin-sdk/src/index.ts', 'export const ok = 1;\nexport type Extra = string;\n');
  write(
    'packages/plugin-sdk/api-surface.json',
    JSON.stringify({
      schemaVersion: 1,
      package: '@linetest/plugin-sdk',
      values: ['ok', 'removedValue'],
      types: [],
    }),
  );
  const errors = checkBoundaries(root);
  expect(errors.some((e) => e.includes('移除了公开值导出 removedValue'))).toBe(true);
  expect(errors.some((e) => e.includes('未登记的新增公开类型导出 Extra'))).toBe(true);
});
