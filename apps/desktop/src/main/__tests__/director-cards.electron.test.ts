import { it } from 'vitest';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
it.skipIf(!electron).each([
  ['scene', '接受试看中的片名包装后只加载正式画面'],
  ['permission', '命令权限展示脱敏详情，未说明命令时优先拒绝'],
])(
  '%s：%s',
  async (scenario) => {
    if (!electron) return;
    await runElectronTest(electron, new URL('./director-cards-runner.ts', import.meta.url), {
      LINETEST_CARD_CASE: scenario,
    });
  },
  60_000,
);

it.skipIf(!electron)(
  '明暗两种主题和两种窗口尺寸下，素材、模型、转场与循环波形不被截断遮挡',
  async () => {
    if (!electron) return;
    await runElectronTest(electron, new URL('./workbench-layout-runner.ts', import.meta.url));
  },
  60000,
);
