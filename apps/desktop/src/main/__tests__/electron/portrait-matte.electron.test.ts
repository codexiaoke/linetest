import { fileURLToPath } from 'node:url';
import { it } from 'vitest';
import { runElectronTest } from './run-electron-test.js';

const electron = process.env.LINETEST_TEST_DESKTOP_ELECTRON;
it.skipIf(!electron)(
  '真实离屏页加载抠像 WASM，核验透明区红字与人像遮挡像素',
  async () => {
    if (!electron) return;
    const { stdout } = await runElectronTest(
      electron,
      new URL('./portrait-matte-runner.ts', import.meta.url),
      {
        LT_TEST_RESOURCES: fileURLToPath(new URL('../../../../resources/', import.meta.url)),
        LT_TEST_SAMPLE: fileURLToPath(new URL('./composition-sample.jpg', import.meta.url)),
      },
    );
    console.info(stdout);
  },
  55000,
);
