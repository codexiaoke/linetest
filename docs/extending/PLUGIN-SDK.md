# `@linetest/plugin-sdk` 契约参考

本文档是 `@linetest/plugin-sdk`（当前契约版本 `SDK_API_VERSION = '1.0.0'`）的完整 API 参考与兼容性规范。

> 公开导出清单由 `packages/plugin-sdk/api-surface.json` 快照锁定，并在 `pnpm check:boundaries` 期间自动校验（详见 [ADR-0005](../architecture/adr/0005-plugin-sdk-manifest-and-api-surface-gate.md)）。

---

## 1. 清单契约（`PluginManifestSchema`）

所有外部插件与内置插件共用同一份声明式清单 Schema：

| 字段 | 类型 | 约束与说明 |
|---|---|---|
| `id` | `string` | 遵循 `IdSchema` 的唯一标识符，不能与已有插件重名 |
| `name` | `string` | 显示名称（1–80 字符） |
| `version` | `string` | 严格 SemVer（如 `1.0.0`、`1.2.0-beta.1`） |
| `apiVersion` | `string` | 宿主 SDK 版本要求，形如 `^1.0` 或 `1.0.0` |
| `description` | `string` | 一句话功能说明（1–300 字符） |
| `author` / `license` | `string?` | 可选作者名（≤ 80 字符）与 SPDX 许可标识（≤ 40 字符） |
| `permissions` | `PluginPermission[]` | 显式声明所需最小权限集合（默认 `[]`） |
| `activationEvents` | `PluginActivationEvent[]` | 至少一项激活触发事件 |
| `contributes` | `PluginContributes` | 静态声明贡献的 `slots`（至少 1 项），以及可选 `tools` / `scenePacks` / `speechDrivers` |

### 权限枚举（`PluginPermission`）

- `network`：允许经宿主受控通道发起外部网络请求
- `read_authorized_dir`：允许只读访问创作者显式授权的本地目录
- `media_generate`：允许调用消耗外部算力/额度的生成式媒体服务（工具强制需用户确认）
- `speech_remote`：允许向远端语音服务发送文本或音频
- `scene_render`：允许注册确定性视觉原语包

### 激活事件（`PluginActivationEvent`）

- `onStartup`：在 `registerModule` 阶段立即激活（非必要请避免，保持启动轻量）
- `onMediaSearch` / `onSpeech` / `onScenePack`：按对应业务槽位首次触发时延迟激活
- `onTool:*` 或 `onTool:<toolName>`：在具体扩展工具被调用前按需激活

### 版本兼容判定（`isCompatibleApiVersion`）

- 主版本号必须相等（`required.major === host.major`）。
- 宿主次版本号必须不低于插件要求（`host.minor >= required.minor`）。
- 校验失败时 `validatePluginManifest` 抛出 `PluginError('API_INCOMPATIBLE', ...)`。

---

## 2. 生命周期与安全上下文（`PluginModule` & `PluginContext`）

通过 `definePluginModule(module)` 定义标准扩展入口（构造时即校验清单与 SDK 版本）：

```ts
export interface PluginModule {
  readonly manifest: PluginManifest;
  activate(context: PluginContext): LinetestPlugin | Promise<LinetestPlugin>;
  deactivate?(): void | Promise<void>;
}
```

宿主在激活时注入最小安全上下文 `PluginContext`（完全隔离 Electron、DOM、Node `fs` 与 SQLite）：

| 属性 / 方法 | 说明 |
|---|---|
| `pluginId` | 当前插件清单中的唯一 `id` |
| `apiVersion` | 当前宿主运行时 `SDK_API_VERSION` |
| `signal` | 宿主传入的 `AbortSignal`，插件应响应取消并及时释放异步操作 |
| `logger` | 受控日志对象 `{ info, warn, error }`，由宿主统一脱敏与落盘 |
| `getSetting(key)` | 读取宿主分配给本插件的只读配置项（`string \| number \| boolean \| undefined`） |
| `registerDisposable(d)` | 注册待回收资源；激活失败回滚或 `uninstall()` 时按 **LIFO 逆序**自动执行 `dispose()` |

卸载清理顺序保证：**先撤下工具并释放名称 → 逆序执行全部 `registerDisposable` → 调用 `plugin.dispose?.()` → 调用 `module.deactivate?.()`**。

---

## 3. 四大稳定扩展槽位（`LinetestPlugin`）

所有槽位均继承 `PluginBase`（`id`、`tools: readonly PluginTool[]`、可选 `dispose?()`）：

| 槽位 `kind` | 接口 | 核心方法 | 宿主约束 |
|---|---|---|---|
| `media_source` | `MediaSourcePlugin` | `search(query, signal)`、`fetch(id, signal)` | 检索返回 `MediaSearchItem[]`，挑选后拉取 `PluginMedia` 经统一入库管线归档 |
| `generative_media` | `GenerativeMediaPlugin` | `generate(prompt, signal)` | 全部工具强制 `requiresConfirmation: true`，未经创作者确认拒绝执行 |
| `speech` | `SpeechPlugin` | `synthesize(text, signal)`、`align(audio, signal)` | 词表沿用整数相对 Tick 契约；`align` 可选返回 `segmentIndex` |
| `scene_pack` | `ScenePackPlugin` | `prepare(scene, signal)`、`evalFrame(prepared, frameIndex, fps)` | `evalFrame` 必须是无时钟、无随机源的纯函数，输出确定性 SVG 字符串 |

### 工具挂载规则（`PluginTool` & `PluginRegistry`）

- 插件声明的每个 `PluginTool` 必须提供 Zod `inputSchema` 与 `outputSchema`。
- 工具名不得与 15 个核心内置工具（`VideoToolSchemas`）或其他已注册插件重名，冲突时整项注册失败。
- 工具执行前后，宿主均会校验 `signal.aborted`、插件启用状态、确认标记与输入/输出 Schema，防止停用或卸载后的旧引用继续生效。

---

## 4. 标准错误模型（`PluginError`）

插件遇到可预期故障时统一抛出 `new PluginError(code, message, options)`，并用 `isPluginError(err)` 判别：

| 错误码 `PluginErrorCode` | 适用场景 | 默认 `retryable` |
|---|---|---|
| `AUTH_FAILED` | 凭据无效、过期或无权访问 | `false` |
| `RATE_LIMITED` | 触发上游限流或配额暂满 | **`true`** |
| `INVALID_CONFIG` | 配置缺失、参数非法或格式不符 | `false` |
| `CANCELLED` | 响应 `AbortSignal` 主动中止 | `false` |
| `UNSUPPORTED` | 当前平台、格式或模型不支持 | `false` |
| `MANIFEST_INVALID` | 清单格式不合法或实例与清单不匹配 | `false` |
| `API_INCOMPATIBLE` | 插件 `apiVersion` 与宿主 SDK 不兼容 | `false` |
| `ACTIVATION_FAILED` | `activate()` 执行期间抛出未捕获异常 | `false` |

---

## 5. SemVer 与 API 表面快照政策

- **新增向后兼容导出**：递增次版本号（`1.x.0`），并在修改 `packages/plugin-sdk/src/index.ts` 后执行：
  ```bash
  pnpm architecture:api-surface:update
  ```
- **删除、改名或缩小既有导出类型**：属于破坏性变更，必须递增主版本号（`2.0.0`）、提交 ADR 并给出迁移指南。
- CI/本地门禁 `pnpm check:boundaries` 会自动核对 `packages/plugin-sdk/src/index.ts` 与 `api-surface.json` 的精确集合，未经显式更新快照的 API 变动会被立即拦截。
