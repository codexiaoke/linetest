import { it } from 'vitest';
import { testFfmpeg } from './asset-analysis-fixtures.js';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
it.skipIf(!electron || !testFfmpeg)(
  '精华版真实编码保留段序、音调和拼接淡变，封面双画幅避开注入人脸且不覆盖同名文件',
  async () => {
    if (!electron || !testFfmpeg) return;
    const { stdout } = await runElectronTest(
      electron,
      new URL('./publish-runner.ts', import.meta.url),
      { LINETEST_FFMPEG_PATH: testFfmpeg },
    );
    console.info(stdout);
  },
  60000,
);
