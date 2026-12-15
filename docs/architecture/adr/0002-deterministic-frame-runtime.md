# ADR-0002：纯帧确定性画面运行时（prepare + evalFrame）

- **状态**：已采纳
- **日期**：2026-12-02
- **涉及模块**：`packages/scene-runtime`、`apps/desktop/src/offscreen`

## 背景与问题

同一工程同时需要满足 60 fps 拖动预览、AI 导演按任意时刻抽帧质检，以及 4K 离线逐帧导出。如果画面组件在渲染期间读取挂钟时间、生成随机数或依赖 CSS `transition` / 浏览器自动播放动画，预览、抽帧与导出的画面就会出现分歧，静止帧去重也无法安全成立。

## 决策

- 将画面渲染严格拆分为两阶段：
  1. **`prepareScene`（准备固化）**：在内容变更时执行一次非实时计算（Shiki 代码跨步配对、Dagre 布局、固定种子手绘路径、双画幅字幕分屏表 `paginateSubtitle`），固化为不可变准备态。
  2. **`evalFrame(frame)`（纯帧求值）**：只接收整数帧号、视口尺寸与准备态，以纯函数返回当前帧描述。
- 主预览窗与离屏导出窗共用同一份 `@linetest/scene-runtime` 合成代码，严禁存在两套渲染语义。
- 自定义画面（`svg` / `canvas2d` / `three` / `html`）均受词法沙箱或无 DOM 白名单净化器约束，禁止时钟、随机源、外部网络资源与不受控动画。

## 考虑过的备选方案

1. **实时播放录屏导出**：无法在慢机器上保证 4K 不掉帧，且容易录进系统抖动。
2. **前后端各写一套渲染器**：极易出现预览与成片排版、字体或动效不一致的回归。

## 影响与守卫

- **正向收益**：乱序跳帧逐像素一致，支持静止帧零重绘复用、多帧拼图抽检与双导出链路像素对齐。
- **成本与权衡**：引入新动效库时必须采用按时间采样接口（如 `spring().next(tMs)`），不得调用自带 `requestAnimationFrame` 的动画 API。
- **自动化守卫**：`eslint.config.mjs` 在 `packages/scene-runtime/src/**` 通过 `no-restricted-syntax` 静态禁用 `Math.random`、`Date.now`、`new Date`、`performance.now`、`crypto.getRandomValues` 与 `crypto.randomUUID`；模板源码受 SHA-256 快照测试锁定。
