# 示例插件：`sample_brand_assets`

本目录提供了一个最小、完整、可编译且随全仓门禁持续运行的外部插件参考实现，演示如何基于 `@linetest/plugin-sdk` 开发符合 Linetest 架构规范的扩展模块。

## 文件组成

- [manifest.ts](manifest.ts)：声明式 `PluginManifest`，展示 `apiVersion` 兼容范围、最小权限集合、延迟激活事件与贡献点。
- [index.ts](index.ts)：使用 `definePluginModule` 实现 `MediaSourcePlugin` 槽位、`PluginContext` 受控配置/日志/资源回收，以及标准 `PluginError` 分类。
- [sample-plugin.test.ts](sample-plugin.test.ts)：基于 `PluginRegistry` 的离线 Vitest 测试，覆盖延迟激活、Zod 工具入出参校验、取消与受控错误、以及 `uninstall` 时的 LIFO 清理顺序。

## 运行测试

```bash
pnpm exec vitest run docs/extending/examples/sample-plugin/sample-plugin.test.ts
```

该示例已接入根级 `tsconfig.tools.json`、`vitest.config.ts`、`eslint` 与 `scripts/check-boundaries.ts`，确保文档示例永远与最新 SDK 契约保持同步。
