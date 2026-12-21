import { createRequire } from 'node:module';
import { it } from 'vitest';
import { runElectronTest } from './run-electron-test.js';

it('真实 Electron 宿主经内存代理访问服务、保留下载重定向和断点并切回直连', async () => {
  const electron = createRequire(import.meta.url)('electron');
  await runElectronTest(electron, new URL('./desktop-network-runner.ts', import.meta.url));
}, 60_000);
