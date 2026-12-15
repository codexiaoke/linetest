import { expect, it } from 'vitest';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;

it.skipIf(!electron)(
  '语音识别页一次保存，实际连接只向绑定的服务发送 Key，拒绝重定向和错误正文',
  async () => {
    if (!electron) return;
    const { stdout, stderr } = await runElectronTest(
      electron,
      new URL('./speech-recognition-runner.ts', import.meta.url),
    );
    expect(stdout + stderr).not.toMatch(/private-response-body|synthetic-recognition-key/);
  },
  60_000,
);
