import { it } from 'vitest';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
it.skipIf(!electron)(
  '真实离屏视口保留横竖屏与 4K 四角的单像素边框',
  async () => {
    if (electron)
      await runElectronTest(electron, new URL('./pixel-viewport-runner.ts', import.meta.url));
  },
  60_000,
);

it.skipIf(!electron)(
  '4K 推拉叠化逐帧保留前景，不缺块、不复用上一帧',
  async () => {
    if (electron)
      await runElectronTest(electron, new URL('./uhd-crossfade-runner.ts', import.meta.url));
  },
  60_000,
);
