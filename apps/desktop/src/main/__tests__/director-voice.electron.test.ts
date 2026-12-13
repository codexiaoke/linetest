import { it } from 'vitest';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;

it.skipIf(!electron)(
  '模拟麦克风采集经本地 MCP 写草稿，确认发送后 ACP 收到审片批注',
  async () => {
    if (!electron) return;
    await runElectronTest(electron, new URL('./director-voice-runner.ts', import.meta.url), {
      LINETEST_VOICE_NODE: process.execPath,
    });
  },
  60_000,
);
