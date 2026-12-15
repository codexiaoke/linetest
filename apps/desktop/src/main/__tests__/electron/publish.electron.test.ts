import { it } from 'vitest';
import { testFfmpeg } from '../fixtures/asset-analysis-fixtures.js';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
it.skipIf(!electron || !testFfmpeg).each([
  ['精华版真实编码保留段序、音调和拼接淡变，封面避开人脸，同名视频与封面独占发布', '0'],
  ['两条编码链路按物理人声时长闪避，精华版及普通局部预览保留跨窗释放，音乐误差不超过 1 dB', '1'],
] as const)(
  '%s',
  async (_, ducking) => {
    if (!electron || !testFfmpeg) return;
    const { stdout } = await runElectronTest(
      electron,
      new URL('./publish-runner.ts', import.meta.url),
      { LINETEST_FFMPEG_PATH: testFfmpeg, LINETEST_TEST_DUCKING: ducking },
    );
    console.info(stdout);
  },
  60000,
);
