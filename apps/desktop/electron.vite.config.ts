import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';

const sceneRequire = createRequire(import.meta.resolve('@linetest/scene-runtime'));
export default defineConfig({
  main: {
    // 与 Node 原生加载一致，flubber 的 module 入口缺少运行时使用的默认导出。
    resolve: { alias: { flubber: sceneRequire.resolve('flubber') } },
    build: {
      // 主进程静态导入的共享包在 Windows 上会触发大量小文件查找。仅合并纯 JS 依赖，
      // 工具子进程与原生模块仍使用独立入口。
      externalizeDeps: {
        exclude: [
          '@linetest/contracts',
          '@linetest/core',
          '@linetest/scene-runtime',
          '@linetest/plugin-sdk',
          'zod',
          '@agentclientprotocol/sdk',
        ],
      },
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
    // 避开 Vite 默认的 5173，并低于系统临时端口段；端口变化会换掉页面源和本地存储，因此被占用时直接报错。
    server: { port: 47613, strictPort: true },
    // 两个渲染入口共享同一份离线字体，构建后随 out/renderer 一起装入 asar。
    publicDir: resolve('resources/fonts'),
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
