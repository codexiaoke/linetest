import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';

export default defineConfig({
  main: {
    build: {
      rolldownOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          'acp-bridge': resolve('src/acp-bridge/index.ts'),
        },
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: false,
      rolldownOptions: {
        input: resolve('src/preload/index.ts'),
        output: { format: 'cjs', entryFileNames: 'index.cjs' },
      },
    },
  },
  renderer: {
    root: resolve('src'),
    build: {
      rolldownOptions: {
        input: {
          workbench: resolve('src/renderer/index.html'),
          offscreen: resolve('src/offscreen/index.html'),
        },
      },
    },
  },
});
