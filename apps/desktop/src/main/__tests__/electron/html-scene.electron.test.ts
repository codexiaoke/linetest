import { it } from 'vitest';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;

it.skipIf(!electron)(
  '真实工作台和离屏页显示点击与三倍推近，乱序重绘不残留旧帧样式',
  async () => {
    if (!electron) return;
    await runElectronTest(electron, new URL('./html-scene-runner.ts', import.meta.url));
  },
  30_000,
);
