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
  '明暗主题和两种窗口尺寸下内容不被截断，设置往返保留时间轴并停用隐藏的快捷键',
  async () => {
    if (!electron) return;
    await runElectronTest(electron, new URL('./workbench-layout-runner.ts', import.meta.url));
  },
  60000,
);
