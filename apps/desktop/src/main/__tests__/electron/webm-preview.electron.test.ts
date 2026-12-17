import { fileURLToPath } from 'node:url';
import { it } from 'vitest';
import { runElectronTest } from './run-electron-test.js';
import { testFfmpeg } from '../fixtures/asset-analysis-fixtures.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;

it.skipIf(!electron || !testFfmpeg)(
  'VP9 和 Opus 的 WebM 原片、代理和双片段精剪卡可以抽帧',
  async () => {
    if (!electron || !testFfmpeg) return;
    const { stdout } = await runElectronTest(
      electron,
      new URL('./webm-preview-runner.ts', import.meta.url),
      {
        LINETEST_FFMPEG_PATH: testFfmpeg,
        LT_TEST_RESOURCES: fileURLToPath(new URL('../../../../resources/', import.meta.url)),
      },
    );
    console.info(stdout);
  },
  60_000,
);
