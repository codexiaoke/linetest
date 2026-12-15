import { it } from 'vitest';
import { testFfmpeg } from '../fixtures/asset-analysis-fixtures.js';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
it.skipIf(!electron || !testFfmpeg)(
  '导演改价同步更新参数卡与价签，乱序预览和 FFmpeg 编码前像素相同，撤销后两处恢复',
  async () => {
    if (!electron || !testFfmpeg) return;
    const { stdout } = await runElectronTest(
      electron,
      new URL('./variables-runner.ts', import.meta.url),
      { LINETEST_FFMPEG_PATH: testFfmpeg },
    );
    console.info(stdout);
  },
  60_000,
);
