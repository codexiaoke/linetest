# Linetest 模块地图

本文档记录当前代码库的权威目录拓扑与职责划分，方便工程师与外部开发者快速定位修改入口。

---

## 一、顶层目录总览

```text
linetest/
├── AGENTS.md                 # AI 与人类协作者的核心红线与工作流速查
├── CONTRIBUTING.md           # 贡献指南（英文） / CONTRIBUTING.zh-CN.md（中文）
├── docs/                     # Diátaxis 开发者文档中心（architecture / standards / extending / protocols）
├── packages/                 # 4 个纯 TypeScript 共享核心包
├── apps/desktop/             # Electron 桌面端应用（唯一系统装配根）
├── skills/linetest-director/ # 随包导演提示词与按需读取的 Agent Skills 知识库
├── native/mac-capture/       # macOS ScreenCaptureKit 单窗口采集工具（Swift）
└── scripts/                  # 架构门禁、打包验证、FFmpeg 与内置导演构建脚本
```

---

## 二、共享核心包（`packages/`）

### 1. `@linetest/contracts`（`packages/contracts/src/`）

零内部依赖，定义全仓唯一的权威数据结构与 Zod Schema：

| 子目录 | 职责 |
|---|---|
| `shared/` | 基础类型（`IdSchema`、有理数帧率、`60,000` Tick 时间基、作品变量 Schema） |
| `work/` | 作品清单 `linetest.json`、课程清单、轨道/片段/候选、命令、修改卡与方案卡 Schema |
| `media/` | 素材登记、代理索引、录屏事件、素材理解（镜头/质量/构图/转写）与语音配置 Schema |
| `templates/` | 作品创作指导（`CreativeGuide`）与三层模板契约（`ComponentTemplate` / `StyleKit` / `DirectorBlueprint` / `.ltpack`）、舞台/原理/实拍包装模板目录与严格参数校验 Schema、模板运行时版本元数据 |
| `catalogs/` | 风格套件、底乐/微音效预设与导出预设目录 |
| `preflight/` | 开机环境体检（硬件/引擎/导演/语音/静默权限）状态与报告契约 |
| `agent/` | 18 个核心 MCP 视频工具输入/输出契约（`tools/`）与提示词元信息 |
| `ipc/` | Preload 窄桥接口类型、`DesktopRequest` 联合与只读 `WorkbenchSnapshot` Schema |

### 2. `@linetest/core`（`packages/core/src/`）

纯领域引擎，仅依赖 `@linetest/contracts`，严禁 DOM / Node fs / Electron：

| 子目录 | 职责 |
|---|---|
| `timeline/` | 有理数帧-Tick 转换、锚点拓扑展开、音频区间调度、构图帧映射与精华版拼接 |
| `commands/` | 领域命令执行、定稿锁判定、作品快照与语义校验 |
| `cards/` | 修改卡/方案卡内存投影、审阅条件核对、可调参数实时求值 |
| `narration/` | 旁白词表对齐、双向 `ripple` / `compress_gaps` 排时、声画同步伸缩与静音排时 |
| `auto-edit/` | 确定性口播精剪、Vlog 踩点蒙太奇、录屏去等待与自动配乐规划引擎 |
| `layout/` | 9:16 竖屏自动重排、素材容器槽位排布与包装构图避让计算 |

### 3. `@linetest/plugin-sdk`（`packages/plugin-sdk/src/`）

面向内部与第三方扩展开发者的稳定契约包，公开 API 表面由 `packages/plugin-sdk/api-surface.json` 快照锁定：

| 文件 | 职责 |
|---|---|
| `manifest.ts` | `SDK_API_VERSION`、`PluginManifestSchema`、权限/激活事件/贡献点与 SemVer 兼容性校验 |
| `lifecycle.ts` | `PluginModule`、`PluginContext`、`PluginDisposable`、`PluginLogger`、`definePluginModule` |
| `errors.ts` | 标准受控错误类 `PluginError`、8 种标准 `PluginErrorCode` 与类型守卫 |
| `plugins.ts` | 四大槽位契约：`MediaSourcePlugin` / `GenerativeMediaPlugin` / `SpeechPlugin` / `ScenePackPlugin` |
| `plugin-registry.ts` | `PluginRegistry`：延迟/启动激活、工具名冲突拦截、确认守卫与 LIFO 资源回收 |

### 4. `@linetest/scene-runtime`（`packages/scene-runtime/src/`）

纯帧确定性画面合成运行时（同时运行于主预览窗与离屏导出窗）：

| 子目录 | 职责 |
|---|---|
| `core/` | `prepareScene` / `evalFrame` 主入口、准备态缓存键、画布坐标与视口比例 |
| `primitives/` | 内置矢量视觉原语（文本、代码演进、图表、公式、终端、手绘标注等） |
| `packs/` | 扩展原语包注册与 `pack_widget` 渲染槽（含内置 `cosmic_scifi`） |
| `compositor/` | 多轨图层合成、电影调色滤镜、13 种确定性转场与纯包装透明层合成 |
| `motion/` | 确定性弹簧、缓动、镜头推近序列（`cameraSequence`）与平滑重绘光标 |
| `subtitles/` | `paginateSubtitle` 横竖双画幅按词分屏与安全区占用计算 |
| `custom-scene/` | 自定义 `svg` / `canvas2d` / `three` 词法沙箱编译与运行 |
| `html-replica/` | `html` 创意舞台与界面复刻无 DOM 白名单净化器、`@scope` 隔离与光标脚本求值 |
| `audit/` | 帧级排版检查（越界、遮挡、字幕重叠、不透明底板感知与人脸/主体避让告警） |

---

## 三、桌面应用（`apps/desktop/src/`）

桌面端源码严格归属 5 个顶层进程目录：

### 1. 主进程五层结构（`apps/desktop/src/main/`）

- `index.ts`：极薄 Electron 启动入口（仅做进程级错误保护与调用 `app/` 引导）。
- **`infra/`（Layer 0）**：原子文件读写、取消信号、日志、参数解析、端口抽象、跨作品全局资源调度（`resource-scheduler.ts`）、引用计数防休眠协调（`power-save.ts`）、`preflight/`（纯本机硬件/引擎/导演/语音/静默权限开机体检）、`download/`（多源 HTTP Range 断点续传与 SHA-256 原子下载器）、`config/`（`config.json`、旧配置幂等迁移含 `system_say` 清理与凭据脱敏）、`media/`（隔离 VM 自定义画面编译器、FFmpeg 音频与 WAV 辅助）。
- **`domains/`（Layer 1，跨子域一律经各自 `index.ts` 访问）**：
  - `work/`：作品/课程读写、SQLite 索引（`storage/`）、作品编辑器（`editor/`）、修改卡/方案卡历史与按卡撤销（`cards/`）。
  - `media/`：媒体入库与内容寻址归档（`ingest/`）、FFmpeg 引擎与 720p 代理（`engine/`）、素材理解队列/构图/画质/全局分析缓存（`analysis/`）。
  - `export/`：离屏光栅化与 HTML 布局测量（`rasterizer/`）、FFmpeg / WebCodecs / ProRes 4444 / 字幕 / 封面 / 发布文案导出（`video/`）。
  - `speech/`：11 种云端、长驻复用池 `mcp_speech` 与本机模型配音网关（`tts/`）、无 GPL `sherpa-onnx` 常驻离线推理工作器（`local-runtime/`）、推荐模型目录/安全解压/导入迁移管理（`models/`）、本地模型/MCP/云端 ASR 识别与对导演说话（`recognition/`）、确定性底乐/微音效与混音（`audio/`）。
  - `templates/`：统一多源 `TemplateRegistry` 与 `RemoteJsonTemplateCatalogProvider`（`registry/`）、离屏首帧缩略图缓存（`thumbnails/`）、12 套原创 HTML 标杆画件与配方（`html-builtin/`）、个人模板沉淀与隔离预审工作线程（`capture/`）、声明式 `.ltpack` ZIP 安全导入导出（`packs/`）、既有 31 套舞台/原理/实拍包装模板（`stage/` / `principle/` / `overlay/`）及版本刷新检测（`versioning/`）。
  - `plugins/`：`PluginHost`、外部资源授权与内置插件清单/实现（`builtin/`）。
  - `capture/`：macOS 单窗口录屏会话调度与点击事件旁车管理。
  - `update/`：GitHub Releases / Generic HTTPS 更新检查器。
- **`agent/`（Layer 2）**：`session/creative-guides.ts`（独立创作模板库与两种导演共用的版本提示）、`acp/`（外部 ACP 连接、权限围栏与通道发现）、`runtime/`（统一 `DirectorRuntime` 契约、`ToolDispatcher` 读写分流调度与质检信号）、`builtin/`（独立 `utilityProcess` Worker 入口/协议/宿主及 `engine/` 第一方内置导演引擎）、`web/`（DeepSeek 官方联网搜索/抓取与 SSRF 硬化宿主直抓降级）、`session/`（导演会话、技能加载与提示词组装）、`video-tools/`（按 `read/` / `propose/` / `templates/` / `deliver/` 组织的 18 个核心视频工具处理器）。
- **`workbench/`（Layer 3）**：`WorkbenchController`、多作品后台运行池（`work-runtime-pool.ts`）、按对话隔离的导演工具端口（`director-work-port.ts`）、IPC 通道注册、快照组装与分域命令处理器 `handlers/`。
- **`app/`（Layer 4）**：主窗/悬浮拍摄条/托盘生命周期、`linetest-media://` 只读媒体协议与应用装配。

### 2. 其他 4 个桌面进程目录

| 目录 | 职责 |
|---|---|
| `preload/` | `contextIsolation: true` 窄桥，全部入参/出参经 `@linetest/contracts` 校验 |
| `acp-bridge/` | 随包极薄 `stdio` MCP 工具桥（由 `ELECTRON_RUN_AS_NODE=1` 拉起并经 UDS/Pipe 连回主进程） |
| `offscreen/` | 隐藏离屏窗口渲染入口：两阶段 `paint` 同步、自定义画布缓存、RTen 构图 WASM 推理与 WebCodecs 编码 |
| `renderer/` | 四层 FSD 界面：`app/`（片场开机自检 `preflight/`、路由与壳）、`pages/`（`welcome` 含最近作品、新建弹窗与旧版模板管理 / `workbench` 含个人模板沉淀弹窗 / `settings` 含本机语音模型库与体检重跑 / `capture-hud`）、`features/`（6 个零互引功能域，含 `resources/templates/` `.ltpack` 管理）、`shared/`（自研 `ui/` 控件、创作模板选择与编辑、样式 Token、快照订阅） |

---

## 四、导演技能、原生采集与工程脚本

| 目录 | 职责 |
|---|---|
| `skills/linetest-director/` | 导演系统提示词 `prompts/` 与 14 个按需读取技能（6 题材 + 8 能力 + `references/`） |
| `native/mac-capture/` | Swift + ScreenCaptureKit 单窗口纯净录制工具与点击坐标采集 |
| `scripts/` | `check-boundaries.ts`（架构与 API 表面门禁）、`architecture/`（检查实现与零债基线）、`check-local.mjs`（本地全量门禁）、`build-ffmpeg-lgpl*.sh`、`verify-ffmpeg-bundle.mjs`、`build-speech-runtime-*.sh`、`verify-speech-runtime.mjs`、`bundle-acp-adapters.mjs`、`lib/bundle-builtin-worker.mjs` |
