import { it } from 'vitest';
import { testFfmpeg } from '../fixtures/asset-analysis-fixtures.js';
import { runElectronTest } from './run-electron-test.js';
const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;

it.skipIf(!electron || !testFfmpeg).each([
  ['四种容器及洞口边界', '0'],
  ['六种新闻与产品包装', '1'],
] as const)(
  '%s 横竖屏试看、抽帧、两种导出编码前像素一致',
  async (_, newsProduct) => {
    if (!electron || !testFfmpeg) return;
    const { stdout } = await runElectronTest(
      electron,
      new URL('./container-runner.ts', import.meta.url),
      { LINETEST_FFMPEG_PATH: testFfmpeg, LINETEST_TEST_NEWS_PRODUCT: newsProduct },
    );
    console.info(stdout);
  },
  60000,
);
