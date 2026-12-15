# 编写场景模板与确定性原语包

Linetest 提供两类画面扩展方式：**内置参数化场景模板**（位于 `apps/desktop/src/main/domains/templates/`）与**可插拔视觉原语包**（通过 `ScenePackPlugin` / `pack_widget` 接入 `@linetest/scene-runtime`）。两者都必须严格遵守[纯帧确定性不变量](../architecture/INVARIANTS.md#4-纯帧确定性pure-frame-determinism)。

---

## 一、参数化场景模板（Stage / Principle / Overlay）

模板分为三类：
- **舞台模板（`stage`）**：片头、分幕、3D/动效背景，源码位于 `domains/templates/stage/sources/*.tpl.js`。
- **原理教学模板（`principle`）**：Token 流水线、公式推演、矩阵网格、分布对比、参数扫描、时间线甘特，源码位于 `domains/templates/principle/sources/*.tpl.js`，支持共用 `beats` 节拍与多状态 `stages`。
- **实拍透明包装与容器（`overlay`）**：口播关键词、Vlog 标题/地点邮戳/取景框/拍立得、新闻角标/滚动快讯/引语卡、产品参数/价格/标注，以及 4 套透明洞口素材容器，源码位于 `domains/templates/overlay/sources/*.tpl.js`。

### 新增或修改内置模板的标准步骤

1. **在 `@linetest/contracts` 定义严格参数 Schema**：
   - 在 `packages/contracts/src/templates/` 下为模板编写 `z.strictObject(...)`（附中文 `describe` 与字段报错文案），并在目录清单登记分组、默认值与是否支持构图避让（`placement`）或素材容器槽（`media`）。
2. **编写外置运行时源码 `*.tpl.js`**：
   - 模板源码独立存放在对应分类的 `sources/<name>.tpl.js`，主进程以 Vite `?raw` 文本导入并在构建器中拼接共享前置函数。
   - **严禁**调用 `Math.random`、`Date.now`、`new Date`、`performance.now`、外部网络资源或不受控定时器；所有视觉演进必须仅依赖 `ctx.timeSec` / `ctx.progress` / `ctx.props`。
   - 同时实现纯函数 `measureElements(ctx)` 上报真实前景内容框与全画幅 `opaqueBackdrop`（实拍透明包装须声明 `opaqueBackdrop: false`，并遵守双行字幕安全净空与横竖屏安全区）。
   - 若字段支持“一处改，处处改”作品变量，确保代入 `{ "$var": id }` 后按原契约重算布局。
3. **升级模板运行时版本与快照**：
   - 任何模板或共享前置函数渲染行为变更，必须同步递增 `packages/contracts/src/templates/scene-template-meta.ts` 中的 `SCENE_TEMPLATE_RUNTIME_VERSION`。
   - 同步更新 `apps/desktop/src/main/domains/templates/__tests__/template-runtime-refresh.test.ts` 中的 SHA-256 哈希快照，并确认横屏 16:9 与竖屏 9:16 均无排版越界或字幕重叠。

> `**/*.tpl.js` 已配置在 `.prettierignore` 与 `eslint.config.mjs` 的忽略列表中，以防止自动格式化无意改动模板源码的 SHA-256 哈希。

---

## 二、视觉原语包扩展（`ScenePackPlugin` & `pack_widget`）

如果你希望在不修改桌面端主进程模板目录的前提下，通过插件提供新的矢量组件（例如电路图、算法数据结构、地理信息图等），应实现 `ScenePackPlugin`：

```ts
export interface ScenePackPlugin {
  readonly id: string;
  readonly kind: 'scene_pack';
  readonly tools: readonly PluginTool[];
  prepare(scene: SceneValue, signal: AbortSignal): Promise<SceneValue>;
  evalFrame(prepared: SceneValue, frameIndex: FrameIndex, fps: RationalFps): string;
}
```

### 关键实现要求

1. **两阶段分离**：
   - 把昂贵的布局、文本测量或几何计算放在 `prepare(scene, signal)`，返回纯 JSON 可序列化的 `prepared` 数据结构。
   - `evalFrame(prepared, frameIndex, fps)` 必须保持同步、无副作用、无时钟依赖，返回合法的确定性 SVG 片段字符串。
2. **清单与权限声明**：
   - 在 `PluginManifest` 中声明 `permissions: ['scene_render']`、`activationEvents: ['onScenePack']`、`contributes: { slots: ['scene_pack'], scenePacks: ['<your_pack_id>'] }`。
   - 可参考内置实现 `apps/desktop/src/main/domains/plugins/builtin/manifests.ts` 中的 `cosmic_scifi` 原语包及 `packages/scene-runtime/src/packs/`。
3. **成片主题隔离**：
   - 原语颜色应优先消费作品 `theme` 参数，绝不读取浏览器 `window.matchMedia('(prefers-color-scheme: ...)')` 或工作台 CSS 变量。

---

## 三、三层模板体系、个人沉淀与声明式 `.ltpack`

自 Phase 3–4 起，所有内置画件、风格与配方统一收口至 `apps/desktop/src/main/domains/templates/` 的 `TemplateRegistry`：

1. **三层正交模型**：
   - **L1 画件模板（`ComponentTemplate`）**：内置 43 套（12 套 100% 原创潮流 HTML 画件 + 31 套舞台/原理/实拍透明包装与容器）以及用户个人画件（存于 `<configDir>/templates/components/<id>/`）。
   - **L2 风格包（`StyleKit`）**：6 套独立于画件与配方的内置风格包（色彩、字体、字幕、转场、人声闪避）以及个人风格（`<configDir>/templates/styles/<id>.json`）；通过受定稿锁保护的 `apply_style_kit` 命令一键整片换肤。
   - **L3 成片配方（`DirectorBlueprint`）**：12 套原创导演配方与个人配方（`<configDir>/templates/blueprints/<id>.json`），仅声明结构节拍、推荐画件与默认风格，不绕过修改卡审阅。
2. **个人模板沉淀与声明式 `.ltpack` 交换**：
   - 创作者可将任意通过校验的 `custom_scene` 片段存为个人画件，或将满意作品存为个人成片配方（缺失匹配风格时同步沉淀个人风格）。
   - `.ltpack` 为纯声明式标准 ZIP（只允许 `pack.json`、`components/<id>/{manifest.json,scene.ts}`、`styles/<id>.json`、`blueprints/<id>.json` 与可选 PNG 缩略图，**零主进程可执行代码**，不改动 `@linetest/plugin-sdk` 表面）。导入时在隔离工作线程完成双画幅三帧确定性、透明度一致性与安全预审，拒绝 Zip Slip / 软链 / 压缩炸弹 / EOCD 注释 / 碰撞内置 ID，且**默认禁止静默覆盖已有个人模板**。
   - 远端只读目录通过实现 `TemplateCatalogProvider` 的 `RemoteJsonTemplateCatalogProvider` 预留（强制 HTTPS + DNS 预解析 + IANA 保留网段阻断 + IP 固定直连，仅返回静态元数据，不执行远端代码）。

---

## 四、自定义 `html` 创意舞台与界面复刻

对于单次作品中的非标准化创意画面或软件界面演示，AI 导演可经 `propose_custom_scene` 产出 `runtime: 'html'` 组件，协议细则见 [界面复刻与 `html` 运行时协议](../protocols/UI-REPLICA.md)。
