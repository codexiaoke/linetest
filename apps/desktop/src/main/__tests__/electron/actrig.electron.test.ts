import { it } from 'vitest';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;

it.skipIf(!electron)(
  'ActRig 在真实离屏页保留底图，横竖切换后同帧像素一致',
  async () => {
    if (!electron) return;
    await runElectronTest(electron, new URL('./actrig-runner.ts', import.meta.url));
  },
  60000,
);
