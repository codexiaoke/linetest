import { expect, it } from 'vitest';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;

it.skipIf(!electron)(
  '模拟麦克风采集经本地 MCP 写草稿，确认发送后 ACP 收到审片批注',
  async () => {
    if (!electron) return;
    const { stderr } = await runElectronTest(
      electron,
      new URL('./director-voice-runner.ts', import.meta.url),
      {
        LINETEST_VOICE_NODE: process.execPath,
      },
    );
    expect(stderr).not.toMatch(/私人指令|secret-not-registered|linetest-voice-.*\.wav/);
  },
  60_000,
);
