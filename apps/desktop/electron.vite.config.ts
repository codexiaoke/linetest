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
        input: {
          index: resolve('src/preload/index.ts'),
          offscreen: resolve('src/preload/offscreen.ts'),
        },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: resolve('src'),
    build: {
      rolldownOptions: {
        onLog(level, log, forward) {
          // 工作台只在 Chromium 客户端执行，路由包声明的 React 服务端组件边界在这里无需保留。
          if (
            log.code === 'MODULE_LEVEL_DIRECTIVE' &&
            log.id?.endsWith('/react-router/dist/production/index.js') &&
            log.message.includes('directive "use client"')
          ) {
            forward('info', {
              message: '工作台在 Electron 客户端运行，已忽略 React Router 的 "use client" 标记。',
            });
            return;
          }
          forward(level, log);
        },
        input: {
          workbench: resolve('src/renderer/index.html'),
          offscreen: resolve('src/offscreen/index.html'),
        },
      },
    },
  },
});
