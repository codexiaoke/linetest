import { it } from 'vitest';
import { testFfmpeg } from '../fixtures/asset-analysis-fixtures.js';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
it.skipIf(!electron || !testFfmpeg)(
  '真实工作台整片试看、逐项拒绝、接受方案并验证成片与底乐',
  async () => {
    if (!electron || !testFfmpeg) return;
    const result = await runElectronTest(
      electron,
      new URL('./whole-plan-runner.ts', import.meta.url),
      { LINETEST_FFMPEG_PATH: testFfmpeg },
    );
    console.info(result.stdout);
  },
  60000,
);
