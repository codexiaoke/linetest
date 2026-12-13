import { it } from 'vitest';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;

it.skipIf(!electron)(
  '真实离屏页查看透明截图、抽检图片片段并试跑 Canvas 图片提案',
  async () => {
    if (!electron) return;
    await runElectronTest(electron, new URL('./image-inspection-runner.ts', import.meta.url));
  },
  55_000,
);
