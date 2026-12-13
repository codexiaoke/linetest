import { it } from 'vitest';
import { testFfmpeg } from './asset-analysis-fixtures.js';
import { runElectronTest } from './run-electron-test.js';
const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;

it.skipIf(!electron || !testFfmpeg)(
  '四种容器横竖屏的洞口边界及试看、抽帧、两种导出编码前像素一致',
  async () => {
    if (!electron || !testFfmpeg) return;
    const { stdout } = await runElectronTest(
      electron,
      new URL('./container-runner.ts', import.meta.url),
      { LINETEST_FFMPEG_PATH: testFfmpeg },
    );
    console.info(stdout);
  },
  60000,
);
