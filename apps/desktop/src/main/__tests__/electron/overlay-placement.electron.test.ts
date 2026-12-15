import { it } from 'vitest';
import { testFfmpeg } from '../fixtures/asset-analysis-fixtures.js';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
it.skipIf(!electron || !testFfmpeg)(
  '导演读取注入的构图缓存，待审抽帧提示遮挡，接受自动选位后导出的关键词位于空白侧',
  async () => {
    if (!electron || !testFfmpeg) return;
    const { stdout } = await runElectronTest(
      electron,
      new URL('./overlay-placement-runner.ts', import.meta.url),
      { LINETEST_FFMPEG_PATH: testFfmpeg },
    );
    console.info(stdout);
  },
  55000,
);
