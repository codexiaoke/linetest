import { it } from 'vitest';
import { runElectronTest } from './run-electron-test.js';
import { testFfmpeg } from '../fixtures/asset-analysis-fixtures.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
const entry = new URL('./import-export-runner.ts', import.meta.url);

it.skipIf(!electron)(
  '真实工作台多选和拖入只登记素材，忽略其他区域并汇总不支持的文件',
  async () => {
    if (electron)
      await runElectronTest(electron, entry, {
        LT_SCENARIO: 'import',
        LINETEST_FFMPEG_PATH: testFfmpeg,
      });
  },
  60_000,
);

it.skipIf(!electron || !testFfmpeg)(
  '真实导出默认统一音量，记住取消选择，小体积双版发布按标题独占命名',
  async () => {
    if (electron && testFfmpeg)
      await runElectronTest(electron, entry, {
        LT_SCENARIO: 'export',
        LINETEST_FFMPEG_PATH: testFfmpeg,
      });
  },
  60_000,
);
