import { fileURLToPath } from 'node:url';
import { it } from 'vitest';
import { runElectronTest } from './run-electron-test.js';
import { testFfmpeg } from '../fixtures/asset-analysis-fixtures.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
it.skipIf(!electron || !testFfmpeg)(
  '真实离屏页检测小脸、人物与文字并重复验证空画面和逐字节一致性',
  async () => {
    if (!electron || !testFfmpeg) return;
    const { stdout } = await runElectronTest(
      electron,
      new URL('./composition-runner.ts', import.meta.url),
      {
        LINETEST_FFMPEG_PATH: testFfmpeg,
        LT_TEST_RESOURCES: fileURLToPath(new URL('../../../../resources/', import.meta.url)),
        LT_TEST_SAMPLE: fileURLToPath(new URL('./composition-sample.jpg', import.meta.url)),
      },
    );
    console.info(stdout);
  },
  55000,
);
