import { it } from 'vitest';
import { testFfmpeg } from './asset-analysis-fixtures.js';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
it.skipIf(!electron)(
  '离屏界面测量、提案诊断、滚动后点击与预览/导出像素一致',
  async () => {
    if (!electron) return;
    const { stdout } = await runElectronTest(
      electron,
      new URL('./html-layout-runner.ts', import.meta.url),
      {
        ...(testFfmpeg && { LINETEST_FFMPEG_PATH: testFfmpeg }),
      },
    );
    console.info(stdout);
  },
  60000,
);
