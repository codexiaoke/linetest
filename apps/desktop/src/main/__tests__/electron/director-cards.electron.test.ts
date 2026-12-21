import { it, onTestFinished } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeProcessFixture } from '../fixtures/process-directory.js';
import { writeSyntheticAgent } from '../../agent/__tests__/acp-test-harness.js';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
it.skipIf(!electron).each([
  ['scene', '接受试看中的片名包装后只加载正式画面'],
  ['permission', '外接命令不弹权限卡，文件保护原因以系统说明展示'],
])(
  '%s：%s',
  async (scenario) => {
    if (!electron) return;
    const root = mkdtempSync(join(tmpdir(), 'lt-card-'));
    onTestFinished(() => removeProcessFixture(root));
    await runElectronTest(electron, new URL('./director-cards-runner.ts', import.meta.url), {
      LINETEST_CARD_CASE: scenario,
      LINETEST_CARD_AGENT: writeSyntheticAgent(root),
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
