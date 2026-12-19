import { it } from 'vitest';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
it.skipIf(!electron)(
  '预览首帧和离屏导出采用随包字体，画布同帧像素一致且播放换帧达标',
  async () => {
    if (electron)
      await runElectronTest(electron, new URL('./film-fonts-runner.ts', import.meta.url));
  },
  60_000,
);
