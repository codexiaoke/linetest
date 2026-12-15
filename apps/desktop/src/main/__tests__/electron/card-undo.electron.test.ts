import { it } from 'vitest';
import { testFfmpeg } from '../fixtures/asset-analysis-fixtures.js';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;

it.skipIf(!electron || !testFfmpeg)(
  '真实工作台撤销第二张卡，时间轴与 MP4 逐帧回到第一张卡',
  async () => {
    if (!electron || !testFfmpeg) return;
    const result = await runElectronTest(
      electron,
      new URL('./card-undo-runner.ts', import.meta.url),
      { LINETEST_FFMPEG_PATH: testFfmpeg },
    );
    console.info(result.stdout);
  },
  60_000,
);
