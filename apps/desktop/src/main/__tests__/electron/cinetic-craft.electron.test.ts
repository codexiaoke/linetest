import { it } from 'vitest';
import { testFfmpeg } from '../fixtures/asset-analysis-fixtures.js';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
const entry = new URL('./cinetic-craft-runner.ts', import.meta.url);

it.skipIf(!electron || !testFfmpeg)(
  '真实 Electron 导出验证 Rec.709、工艺原语、ctx.audio、三款新转场、声像平移与音频体检',
  async () => {
    if (!electron || !testFfmpeg) return;
    await runElectronTest(electron, entry, {
      LT_SCENARIO: 'export-craft',
      LINETEST_FFMPEG_PATH: testFfmpeg,
      ...(process.env.LT_CRAFT_OUT_DIR ? { LT_CRAFT_OUT_DIR: process.env.LT_CRAFT_OUT_DIR } : {}),
    });
  },
  90_000,
);

it.skipIf(!electron)(
  '真实 Electron 离屏体检捕获局部单帧闪断与冷场，工作台展示手机外放监听与三款新转场并校验跨集底乐避重',
  async () => {
    if (!electron) return;
    await runElectronTest(electron, entry, {
      LT_SCENARIO: 'motion-and-ui',
      ...(testFfmpeg ? { LINETEST_FFMPEG_PATH: testFfmpeg } : {}),
    });
  },
  90_000,
);
