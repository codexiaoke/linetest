import { fileURLToPath } from 'node:url';
import { it } from 'vitest';
import { runElectronTest } from './run-electron-test.js';
import { testFfmpeg } from '../fixtures/asset-analysis-fixtures.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;

// av1-black-white.ivf 为本测试自产的纯色序列，按 CC0 提供，不含外部素材。
// 随包 FFmpeg 生成 1280×720、30 fps 的两秒黑场，仅第 36～53 帧为白场。
// 仅制作夹具时用 Ubuntu 24.04 的 aomenc 3.8.2 --codec=av1 --good --cpu-used=6 --ivf 编码。
it.skipIf(!electron || !testFfmpeg)(
  'AV1 实际入库、分析、抽音、代理与成片逐帧一致，换作品复用并从设置清空',
  async () => {
    if (!electron || !testFfmpeg) return;
    const { stdout } = await runElectronTest(
      electron,
      new URL('./asset-analysis-av1-runner.ts', import.meta.url),
      {
        LINETEST_FFMPEG_PATH: testFfmpeg,
        LT_TEST_RESOURCES: fileURLToPath(new URL('../../../../resources/', import.meta.url)),
        LT_TEST_AV1: fileURLToPath(new URL('./av1-black-white.ivf', import.meta.url)),
      },
    );
    console.info(stdout);
  },
  60000,
);
