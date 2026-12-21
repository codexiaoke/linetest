# Linetest 核心架构不变量

本文档列出仓库中**不可破坏的 8 条系统不变量**。任何新功能、重构或扩展都不得削弱下列约束；若确需调整，必须先提交 [ADR](adr/TEMPLATE.md) 并同步更新对应门禁。

---

## 1. 主进程唯一状态源（Single State Owner）

- **不变量**：作品 `linetest.json` 与 `.linetest/index.sqlite` 的写权唯一归属 Electron 主进程；渲染进程只消费不可变只读快照 `WorkbenchSnapshot` 并经固定 Preload 通道发送结构化请求。
- **为什么**：消除双端状态漂移、防止渲染层并发写坏作品文件，并保证所有修改可审计、可回滚。
- **守卫机制**：`scripts/check-boundaries.ts` 禁止 `renderer` 与 `offscreen` 导入 `main` / `preload` / `acp-bridge` 及一切 Node/Electron 系统模块。

## 2. 修改卡审阅与定稿锁不可绕过（Review & Lock Safety）

- **不变量**：所有来自 AI 导演的时间轴、画面、旁白、变量与精华版改动必须经修改卡或整片方案卡审阅。任何权限档位下都不可绕过定稿锁（`blocked_by_lock`）。外接 ACP 的档位只控制修改卡审阅，命令和工具只授权一次。
- **为什么**：确保创作者对成片拥有最终控制权，已满意的镜头绝不被后续对话意外破坏。
- **守卫机制**：`packages/core` 命令执行与 `domains/work/cards` 接受前预检强制校验锁集合与宿主审阅版本哈希；相关单测覆盖单卡、整片方案卡与按卡撤销。

## 3. 整数 60,000 Tick 时间基（Exact Timebase）

- **不变量**：时间轴内部一律采用 `1 秒 = 60,000 Ticks` 整数刻度；非整帧率（如 `24000/1001`、`30000/1001`）必须从绝对帧号通过有理数换算边界，严禁逐帧累加浮点秒。
- **为什么**：`60,000` 可整除 24/25/30/48/50/60/120 fps 及主流音频采样率，彻底消除长片音画漂移。
- **守卫机制**：`@linetest/contracts` 中 `TickSchema` 强制整数校验；`packages/core/src/timeline/` 集中维护换算纯函数。

## 4. 纯帧确定性（Pure Frame Determinism）

- **不变量**：同一作品与准备态在任意乱序重复调用 `evalFrame(frame)` 时，预览、试看、抽帧与两条导出路径产出的画面必须逐像素一致。
- **为什么**：抽帧质检、离线逐帧渲染与静止帧复用都依赖帧求值无副作用、无时钟依赖。
- **桌面预览与导出**：顺播仅允许单个无裁剪、无特效、无转场、宽高比一致的全幅视频直接显示解码像素。取帧按源时间戳半开区间匹配，暂停、倒放、缺帧与不支持的编码回到精确定位。自定义内容和合成文档始终在沙箱内。Windows 的离屏视口独立于桌面缩放，裁切仅移除目标边缘之外的取整余量，禁止放大欠尺寸截图。
- **守卫机制**：`eslint.config.mjs` 在 `packages/scene-runtime/src/**` 静态禁止 `Math.random`、`Date.now`、`new Date`、`performance.now`、`crypto.getRandomValues` 与 `crypto.randomUUID`；自定义画面编译器在主进程走带超时保护的独立 `node:vm` 上下文，`validateCustomSceneCode` 拦截挂钟时间、真随机、异步定时器、网络请求与宿主窗口环境全局变量；`html` 运行时通过 `@scope` 隔离样式并强制关闭浏览器自动 `transition` / `animation`，成片渲染运行于无脚本预览 `iframe`（普通帧 `sandbox=""`，内置字体帧仅放行同源并以 CSP 禁止外部加载） 与受 CSP 隔离的离屏光栅化窗口（详见 [ADR-0008](adr/0008-unrestricted-canvas-and-inline-media.md)）。

## 5. 工作台双主题与成片画面严格隔离（Theme Isolation）

- **不变量**：工作台 UI 通过 `data-theme="dark" | "light"` 切换语义 CSS Token，严禁硬编码色值；界面主题绝不得渗透进预览或离屏窗口的 `scene-runtime` 成片画布。
- **为什么**：无论创作者使用暗黑或明亮模式剪辑，所见画面都必须与导出成片 100% 一致。
- **守卫机制**：成片画布仅消费作品 `linetest.json` 主题配置；渲染层样式门禁与边界检查隔离 `shared/styles/theme-tokens.css` 与画面渲染层。

## 6. 原子落盘与路径安全沙箱（Atomic Persistence & Path Sandbox）

- **不变量**：更新 `linetest.json` 与 `~/.linetest/config.json` 必须先写同目录临时文件再原子 `rename`。`config.json` 固定 `0600` 权限且永不进入作品目录。ACP 结构化文件操作与文件代理按 `fs.realpath` 保护作品内的 `linetest.json`、`.linetest/` 和 `.pi/` 免遭改写，禁止读写本机凭据配置。作品外普通文件可读写，命令由外接智能体的沙箱负责。详见 [ADR-0009](adr/0009-acp-permissions.md)。
- **为什么**：防止进程中断写坏作品，避免泄露凭据或把脚本中的字符串误当作文件路径。
- **守卫机制**：`main/infra/` 原子写原语、`agent/acp/` 路径围栏单测及凭据脱敏测试（验证快照与日志不含任何明文密钥）。

## 7. 单向无环与子域封装（Acyclic Layered Architecture）

- **不变量**：共享包、主进程五层、渲染层四层严格单向依赖；跨主进程业务子域与渲染层功能域仅经公开桶 `index.ts` 通信；全仓保持 **0 运行时循环依赖、0 类型循环依赖、0 架构基线豁免**。
- **为什么**：控制模块耦合半径，保证局部修改可预测、单测可独立运行、新人可快速定位边界。
- **守卫机制**：`pnpm check:local` 每次执行 `scripts/check-boundaries.ts` 与 `eslint --max-warnings 0`，`scripts/architecture-baseline.json` 保持全零状态。

## 8. 商业友好许可与零 GPL 工具链（License Boundary）

- **不变量**：全仓禁止 GPL 传染依赖与受限商业渲染库；随包 FFmpeg 必须采用纯 LGPL 配置（`--disable-gpl --disable-nonfree --disable-version3`），随包离线语音推理引擎必须采用禁用 `espeak-ng` / `piper-phonemize` 的纯净 Apache-2.0 `sherpa-onnx` 构建，随包内置导演依赖经构建期许可闸门逐项核验。
- **为什么**：保护 Linetest 的 MIT 开源分发权与用户商用自由。
- **守卫机制**：`scripts/verify-ffmpeg-bundle.mjs`（校验 FFmpeg 许可证及 Mach-O/PE 动态库依赖）、`scripts/verify-speech-runtime.mjs`（校验离线语音二进制与动态库零 GPL / `espeak` 符号污染）与 `scripts/lib/bundle-builtin-worker.mjs`（随包内置导演单文件 Worker 全部依赖许可闸门，严禁 GPL / Mbed TLS / `quickjs-wasi` 豁免）。
