# 10 分钟构建你的第一个 Linetest 扩展

本教程带你从零编写一个基于 `@linetest/plugin-sdk` 的标准声明式扩展模块，并运行 Vitest 完成清单校验、按需激活、工具调用、受控错误处理与资源逆序清理验证。

> 完整可运行示例已随仓库维护在 [examples/sample-plugin/](examples/sample-plugin/README.md)，每次 `pnpm check:local` 都会对其进行类型检查与自动化测试。

---

## 第一步：确认前置环境

确保本地已安装 Node 24 与 pnpm 10 并能通过基础检查：

```bash
pnpm install --frozen-lockfile
pnpm exec vitest run docs/extending/examples
```

---

## 第二步：选择扩展点

Linetest 为外部开发者提供 4 类官方扩展路径，请按场景选择最轻量的一种：

| 你想扩展什么 | 推荐路径 | 参考文档 |
|---|---|---|
| **调整导演剪辑审美、节奏与题材配方** | 零代码编写导演技能 `SKILL.md` | [DIRECTOR-SKILLS.md](DIRECTOR-SKILLS.md) |
| **接入外部图库、生图/生视频、语音或原语包** | 使用 `@linetest/plugin-sdk` 编写插件模块 | [PLUGIN-SDK.md](PLUGIN-SDK.md) |
| **新增参数化场景模板或确定性动效组件** | 编写 `*.tpl.js` 模板或 `ScenePackPlugin` | [SCENE-TEMPLATES-PACKS.md](SCENE-TEMPLATES-PACKS.md) |
| **接入新的 TTS 语音合成或本地 ASR 识别服务** | 实现 `SpeechProvider` 或 `linetest-asr/1` MCP | [SPEECH-PROVIDERS.md](SPEECH-PROVIDERS.md) |

以下演示最常见的 **Plugin SDK 插件模块** 开发流程。

---

## 第三步：编写声明式清单（`manifest.ts`）

每个标准扩展必须先声明 `PluginManifest`，向宿主披露身份、兼容的 SDK 版本范围（`apiVersion`）、最小权限集合、按需激活事件与贡献点：

```ts
import type { PluginManifest } from '@linetest/plugin-sdk';

export const SAMPLE_PLUGIN_MANIFEST: PluginManifest = {
  id: 'sample_brand_assets',
  name: '示例品牌素材库',
  version: '1.0.0',
  apiVersion: '^1.0',
  description: '演示声明式清单、延迟激活与受控错误处理的最小素材源插件。',
  author: 'Linetest Community',
  license: 'MIT',
  permissions: ['read_authorized_dir'],
  activationEvents: ['onMediaSearch', 'onTool:search_brand_assets'],
  contributes: {
    slots: ['media_source'],
    tools: ['search_brand_assets'],
  },
};
```

关键要点：
- `apiVersion` 使用 `^1.0` 表示要求主版本号 `1` 且宿主次版本 `>= 0`。
- 若希望按需加载而非启动即执行，请勿填入 `onStartup`，改用具体事件（如 `onMediaSearch`、`onTool:<toolName>`）。

---

## 第四步：使用 `definePluginModule` 实现插件生命周期（`index.ts`）

使用 `definePluginModule` 包装清单与 `activate(context)` / `deactivate()`：

```ts
import {
  definePluginModule,
  PluginError,
  type MediaSourcePlugin,
  type PluginContext,
} from '@linetest/plugin-sdk';
import { z } from 'zod';
import { SAMPLE_PLUGIN_MANIFEST } from './manifest.ts';

export const sampleBrandPluginModule = definePluginModule({
  manifest: SAMPLE_PLUGIN_MANIFEST,
  activate(context: PluginContext): MediaSourcePlugin {
    context.logger.info('示例品牌素材插件已激活', { apiVersion: context.apiVersion });
    context.registerDisposable({
      dispose() {
        context.logger.info('已释放示例插件资源');
      },
    });
    // 返回实现 MediaSourcePlugin 契约的实例（完整代码见 examples/sample-plugin/index.ts）
    ...
  },
});
```

开发约束：
- **严禁直接访问 Electron、DOM、Node `fs` 或 SQLite**，一律通过 `PluginContext` 读取配置、响应 `signal` 取消与登记 `disposable`。
- **所有可预期业务错误统一抛出 `PluginError`**（如 `INVALID_CONFIG`、`AUTH_FAILED`、`RATE_LIMITED`、`CANCELLED`），由宿主负责分类展示与脱敏，切勿把原始密钥或敏感 URL 拼进错误信息。

---

## 第五步：在 `PluginRegistry` 中编写离线单测

无需启动 Electron，直接通过 `PluginRegistry` 验证清单加载、延迟激活、工具输入输出 Zod 校验、异常分类及 `uninstall()` 逆序回收：

```bash
pnpm exec vitest run docs/extending/examples/sample-plugin/sample-plugin.test.ts
```

完整源码见：
- [examples/sample-plugin/manifest.ts](examples/sample-plugin/manifest.ts)
- [examples/sample-plugin/index.ts](examples/sample-plugin/index.ts)
- [examples/sample-plugin/sample-plugin.test.ts](examples/sample-plugin/sample-plugin.test.ts)
