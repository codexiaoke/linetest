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
    'apps/desktop/src/renderer/Page.tsx',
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
  ['apps/desktop/src/renderer/App.tsx', "import '@linetest/plugin-sdk';"],
  ['apps/desktop/src/renderer/App.tsx', "import '@linetest/core';"],
  ['apps/desktop/src/renderer/App.tsx', "import fs from 'node:fs';"],
  ['apps/desktop/src/renderer/App.tsx', "import 'electron';"],
  ['apps/desktop/src/renderer/App.tsx', "export * from '../main/index.js';"],
  ['apps/desktop/src/renderer/Page.tsx', "import('../acp-bridge/socket.js');"],
  ['apps/desktop/src/offscreen/render.ts', "import { api } from '../preload/index.js';"],
])('定位违规来源 %s %s', (file, source) => {
  write(file, '// 合成的门禁反例\n' + source);
  const errors = checkBoundaries(root);
  expect(errors).toHaveLength(1);
  expect(errors[0]).toContain(file + ':2');
});
