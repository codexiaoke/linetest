# ADR-0005：Plugin SDK 声明式清单、生命周期与 API 表面快照门禁

- **状态**：已采纳
- **日期**：2026-12-15
- **涉及模块**：`packages/plugin-sdk`、`apps/desktop/src/main/domains/plugins`、`scripts/architecture/check-api-surface.ts`

## 背景与问题

早期 `@linetest/plugin-sdk` 仅提供纯运行时槽位接口与同步 `register()`，缺乏插件清单契约、SDK 版本兼容校验、权限声明、按需延迟激活、受控上下文隔离与标准错误码，也没有防止无意破坏公开导出 API 的机械检查，难以安全向第三方开发者开放扩展生态。

## 决策

- 引入声明式清单 `PluginManifestSchema`（含 `id`、`version`、`apiVersion`、`permissions`、`activationEvents`、`contributes`）及 SemVer 主次版本兼容性校验（`SDK_API_VERSION = '1.0.0'`、`isCompatibleApiVersion`）。
- 引入 `PluginModule` + `definePluginModule` 与最小安全上下文 `PluginContext`（隔离 Electron / DOM / Node fs / SQLite，仅提供 `signal`、`logger`、`getSetting`、`registerDisposable`），在 `PluginRegistry` 中支持 `registerModule` / `activateModule` 延迟激活与 LIFO 逆序资源清理，同时 100% 向后兼容既有 `register()`。
- 引入标准错误类 `PluginError` 及 8 种受控错误码，供宿主分类提示与脱敏。
- 内置 5 个插件在 `main/domains/plugins/builtin/manifests.ts` 率先狗食同一份 `PluginManifestSchema`。
- 在 `packages/plugin-sdk/api-surface.json` 锁定公开导出符号（区分值导出与类型导出），由 `scripts/architecture/check-api-surface.ts` 在 `pnpm check:boundaries` 阶段强制比对，防止意外破坏性变更。

## 考虑过的备选方案

1. **直接暴露宿主内部类给插件**：耦合过紧，主进程任意内部重构都会破坏外部插件，且无法约束文件系统与凭据访问。
2. **仅靠人工评审维护 SDK 兼容性**：容易在普通重构中无意删除或改名公开导出。

## 影响与守卫

- **正向收益**：外部开发者拥有稳定、可测试、边界明确的扩展契约；任何 SDK 公开导出变更都必须在提交中显式更新 `api-surface.json` 并经过评审。
- **成本与权衡**：合法新增或变更 SDK 公开导出时需执行 `pnpm architecture:api-surface:update` 并同步更新文档。
- **自动化守卫**：`scripts/architecture/check-api-surface.ts` 接入 `pnpm check:local`；`docs/extending/examples/sample-plugin/` 随全仓 Vitest 持续运行验证。
