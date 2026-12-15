import { it } from 'vitest';
import { testFfmpeg } from '../fixtures/asset-analysis-fixtures.js';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
it.skipIf(!electron || !testFfmpeg)(
  '真实离屏包装导出保留直通颜色、字幕和容器洞口，重复编码一致',
  async () => {
    if (!electron || !testFfmpeg) return;
    const { stdout } = await runElectronTest(
      electron,
      new URL('./overlay-export-runner.ts', import.meta.url),
      { LINETEST_FFMPEG_PATH: testFfmpeg },
    );
    console.info(stdout);
  },
  60000,
);
