import { it } from 'vitest';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
it.skipIf(!electron)(
  '离屏首帧即采用随包字体，缺字回退和乱序重绘稳定',
  async () => {
    if (electron)
      await runElectronTest(electron, new URL('./film-fonts-runner.ts', import.meta.url));
  },
  60_000,
);
