import { it } from 'vitest';
import { testFfmpeg } from '../fixtures/asset-analysis-fixtures.js';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;

it.skipIf(!electron || !testFfmpeg)(
  '导演放置录屏取段并接受后，导出帧在点击位置推近再回拉',
  async () => {
    if (!electron || !testFfmpeg) return;
    const { stdout } = await runElectronTest(
      electron,
      new URL('./capture-zoom-runner.ts', import.meta.url),
      { LINETEST_FFMPEG_PATH: testFfmpeg },
    );
    console.info(stdout);
  },
  60_000,
);
