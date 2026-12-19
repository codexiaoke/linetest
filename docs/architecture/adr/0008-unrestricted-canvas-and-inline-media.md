# ADR-0008：无限制纯帧画布与代码直嵌真实素材（`lt-asset://`）

- **状态**：已采纳
- **日期**：2026-12-17
- **涉及模块**：`packages/scene-runtime`、`apps/desktop/src/renderer/features/preview`、`apps/desktop/src/offscreen`、`apps/desktop/src/main/domains/export`

## 背景与问题

Linetest 的主窗口成片预览运行于禁脚本的预览 `iframe`，离屏导出与抽帧运行于受严格 CSP（`default-src 'none'; img-src data: blob:`）约束且无工作台控制桥的独立隐藏窗口。

内置字体帧使用固定空壳 `sandbox="allow-same-origin"`，让父窗口将已加载的 FontFace 加入子文档并等待 `fonts.ready`。不授予脚本权限，作品 HTML 只能写入子文档的 body。空壳 CSP 默认拒绝资源，仅允许内联样式与 data/blob 图片，禁止基址覆盖及表单提交。普通帧仍用 `sandbox=""`。不新增字体协议，字体 URL 只由随包目录条目构造。实测独立不透明来源的子文档在每次导航时都会重新解码同一字体，无法复用父窗口预热结果。

在此容器隔离已成立的前提下，早期在 `@linetest/scene-runtime` 内额外叠加的 HTML/SVG 标签与属性白名单、手写 CSS 分词剥离器、3D 变换/零透明度告警以及 JS `TypedArray`/原型 `.constructor` 全局封锁带来了严重的负向代价：

1. 大模型编写的现代 CSS（CSS 嵌套、`@` 规则、3D `perspective` 透视、复杂滤镜与遮罩）及 Three.js / Canvas 二进制顶点与像素缓冲区（`Float32Array`、`Uint8Array`）频繁被静默剥离或编译报错打回，严重压制画面质感；
2. `html` 与 `svg` 代码画布被禁止引用作品已登记的图片与视频素材，迫使分屏、设备样机、图文混排等场景退化为跨多条轨道手动拼凑归一化镂空洞口，既脆弱又限制创意表达。

## 决策

1. **画布层只对「纯帧确定性结果」负责，全面解除表达与语法限制**：
   - 移除 HTML/SVG 标签与属性白名单、手写 CSS 分词剥离器及 `transform_3d` / `hidden_opacity` / `canvas` / `will_change` 等审美限制诊断；仅执行无损 XHTML 语法配平（保障 `<foreignObject>` 与 SVG XML 序列化一致，并将 `<video>` 标签自动映射为帧精确图像节点）及外层 `@scope` 作用域包裹与强制禁用浏览器自动 `transition` / `animation`。
   - 移除 JS 运行时对 `TypedArray`、`ArrayBuffer`、`Object` 反射及四端 `Function.prototype.constructor` 的封锁；静态检查仅拦截破坏帧一致性的非确定性源（`Math.random`、挂钟 `Date` / `performance`、异步定时器、外部模块导入、网络请求与宿主窗口尺寸全局变量）。
2. **打通代码画布直嵌真实素材协议（`lt-asset://`）**：
   - 允许 `html` 与 `svg` 自定义画面在 `<img>`、`<video>`、SVG `<image>` 及 CSS `url()` 中通过 `lt-asset://<assetId>`（支持 `at`、`in`、`out`、`speed`、`loop` 秒级参数及 `ctx.asset()` 助手）直接嵌入作品已登记图片与视频素材。
   - `evalFrame` 按整数时间基精确换算每个内嵌引用的源帧号 `sourceFrame` 并登记至 `FrameLayer.inlineMedia`；实时预览（720p 短 GOP 代理池）与离屏导出（原片逐帧解码）统一经既有 `MediaFrameImages` 通道注入帧位图，确保预览与导出逐像素一致。

## 影响与守卫

- **正向收益**：彻底释放大模型原生 HTML5 / CSS3 / SVG / Canvas 2D / Three.js 的视觉表达上限，并使代码与真实实拍素材在单图层内无缝融合。
- **自动化守卫**：`eslint.config.mjs` 与 `validateCustomSceneCode` 继续守卫非确定性时间/随机源；单测验证现代 CSS、3D 透视、`TypedArray` 与 `lt-asset://` 内嵌视频/图片在乱序抽帧下的确定性一致性。
