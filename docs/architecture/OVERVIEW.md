# Linetest 系统架构总览

本文档说明 Linetest 的整体进程边界、包间单向依赖、主进程五层架构、渲染层四层 FSD、渲染导出双管线、作品目录模型、内置导演接入机制以及第三方开源协议边界。

- 详细目录与文件归属见 [模块地图（MODULE-MAP.md）](MODULE-MAP.md)
- 不可破坏的核心约束见 [架构不变量（INVARIANTS.md）](INVARIANTS.md)
- 关键取舍背景见 [架构决策记录（adr/）](adr/0001-integer-tick-timebase.md)

---

## 一、进程拓扑与通信边界

Linetest 桌面端由 6 类边界清晰的运行单元组成。**Electron 主进程是整个系统唯一的状态写入源与系统资源装配根**：

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ 主窗口渲染进程（renderer）                                               │
│  app/ -> pages/ -> features/ -> shared/   (React 19 + MemoryRouter)    │
│  · 只读消费 WorkbenchSnapshot，绝不直连 SQLite / Node fs / Electron      │
└──────────────▲─────────────────────────────────────────│────────────────┘
               │ 只读快照推送 / 媒体协议 linetest-media://  │ 结构化命令 dispatch
┌──────────────│─────────────────────────────────────────▼────────────────┐
│ 预加载桥（preload · contextIsolation: true）                             │
│  · 暴露受 Zod 校验的窄桥 window.linetest                                 │
└──────────────▲─────────────────────────────────────────│────────────────┘
               │                                         ▼
┌──────────────┴──────────────────────────────────────────────────────────┐
│ Electron 主进程（main · 唯一状态源）                                      │
│  app -> workbench -> agent -> domains/* -> infra                        │
│  · 持有唯一 linetest.json 写权、node:sqlite 连接、JobQueue、PluginHost    │
├──────────────────────┬───────────────────────────┬──────────────────────┤
│ stdio NDJSON (ACP) / │ 隐藏离屏窗口 (offscreen)   │ 系统原生/媒体子进程    │
│ utilityProcess + Port│ ▼                         │ ▼                    │
│ ▼                    │ · 4K 逐帧确定性渲染        │ · 纯 LGPL ffmpeg     │
│ 本机外部智能体 /      │ · 排版/构图 WASM 推理      │ · mac-capture (Swift)│
│ 第一方内置导演 Worker │ · WebCodecs 离屏导出兜底   │ · 本地 ASR/TTS MCP   │
│ ▲                    └───────────────────────────┴──────────────────────┘
│ │ 本地 UDS / Pipe（外部 ACP）或 MessagePort（内置导演 Worker）
│ └── acp-bridge（外部 ACP 极薄 stdio 桥） / ToolDispatcher（内置导演直连）
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 二、工作区共享包与单向依赖

仓库以 `pnpm workspace` 划分为 4 个纯 TypeScript 共享包和 1 个桌面应用装配根。跨包依赖严格受 `scripts/check-boundaries.ts` 门禁强制检验：

```text
               ┌────────────────────────┐
               │  @linetest/contracts   │  零内部依赖；Zod Schema 与跨进程权威类型
               └───────▲────────▲───────┘
          ┌────────────┘        │        └────────────┐
          │                     │                     │
┌─────────┴─────────┐ ┌─────────┴─────────┐ ┌─────────┴──────────┐
│  @linetest/core   │ │@linetest/plugin-sdk│ │@linetest/scene-runtime│
│ 纯领域内核：时间轴 │ │ 四大扩展槽位契约、 │ │ 纯帧确定性运行时：   │
│ Tick/锚点/修改卡   │ │ 清单、生命周期、   │ │ prepare + evalFrame │
│ 零 DOM/Node/FS    │ │ API 表面快照锁定   │ │ 零主进程/Node 依赖   │
└─────────▲─────────┘ └─────────▲─────────┘ └─────────▲──────────┘
          │                     │                     │
          └──────────────┬──────┴──────────────┬──────┘
                         │                     │
            apps/desktop/main              apps/desktop/renderer & offscreen
          （可依赖全部 4 个共享包）         （仅允许依赖 contracts 与 scene-runtime）
```

- **禁止相对路径跨包穿透**：跨包引用一律经目标包 `package.json` 声明的公开 `exports`。
- **全仓零循环依赖**：`check-boundaries.ts` 使用 Tarjan 强连通分量算法检测全部源码边，强制 **0 运行时循环依赖、0 类型循环依赖**。

---

## 三、主进程五层架构与子域公开桶

主进程 `apps/desktop/src/main/` 严格划分为 5 个单向层次（`infra < domains < agent < workbench < app`），只允许高层依赖低层，严禁逆向依赖：

| 层级 | 目录 | 职责 | 允许依赖 |
|---|---|---|---|
| **Layer 4** | `app/` | 应用装配、窗口生命周期、菜单/托盘、自定义媒体协议、更新轮询与退出清理 | `workbench`, `agent`, `domains/*`, `infra` |
| **Layer 3** | `workbench/` | 渲染层 IPC 注册、`WorkbenchController`、多作品后台运行池 `WorkRuntimePool`、分域命令处理器 `handlers/` 与只读快照装配 | `agent`, `domains/*`, `infra` |
| **Layer 2** | `agent/` | ACP 宿主连接、第一方内置导演 `utilityProcess` 引擎、SSRF 防护联网查证、权限与路径沙箱、会话管理与 18 个核心视频工具实现 | `domains/*`, `infra` |
| **Layer 1** | `domains/*` | 8 个高内聚业务子域（`work` / `media` / `export` / `speech` / `templates` / `plugins` / `capture` / `update`） | 本子域内部、其他子域的**公开桶 `index.ts`**、`infra` |
| **Layer 0** | `infra/` | 纯基础设施（配置读写与脱敏、开机环境体检 `preflight/`、多源断点下载器 `download/`、跨作品并发调度 `GlobalResourceScheduler`、引用计数防休眠 `PowerSaveCoordinator`、隔离 VM 自定义画面编译器、原子文件操作、日志、端口接口、FFmpeg 音频辅助） | 外部包与共享契约（绝不引用上层） |

**子域封装铁律**：主进程中任何跨子域引用 `domains/<domain>` 的代码，**必须且只能经 `domains/<domain>/index.ts` 公开桶导入**，禁止直接导入子域内部实现文件；同子域内部按职责细分目录，不得产生循环依赖。详见 [ADR-0004](adr/0004-main-five-layer-and-domain-barrels.md)。

---

## 四、渲染层四层 FSD 与双主题隔离

渲染进程 `apps/desktop/src/renderer/` 采用严格四层 Feature-Sliced Design：

```text
index.ts -> app/ -> pages/<page>/index.ts -> features/<domain>/index.ts -> shared/
```

- **零横向耦合**：`features/` 下 6 个领域（`agent` / `timeline` / `preview` / `resources` / `course` / `capture`）之间互相 **0 依赖**，跨功能联动一律经 `pages/workbench` 编排或发往主进程 `dispatch`。
- **路由纪律**：页面切换统一使用 `react-router` 的 `MemoryRouter`，严禁使用改动主帧 `file://` URL 的 `BrowserRouter` / `HashRouter`，保持 Electron IPC 来源鉴权稳定。
- **双主题与成片绝对隔离**：
  - 工作台界面通过根容器 `data-theme="dark" | "light"` 消费 `shared/styles/theme-tokens.css` 中的语义 CSS 变量，默认暗黑科技风，同时完整支持白天明亮风及跟随系统；组件源码与 `*.module.css` 严禁硬编码颜色值。
  - 预览窗与离屏窗口内的 `scene-runtime` 视频成片画布与工作台主题完全隔离，成片配色仅由作品 `linetest.json` 的主题配置决定，切换软件黑白界面绝不改变视频成片任何一帧像素。
  - 工作台渲染进程通过持久的 `SurfaceHost` 绘制 Canvas 2D / Three.js。顺播和拖动播放头时按预览区 CSS 尺寸光栅化（原宽高的 25%～50%），保留作品逻辑坐标和整数帧号。松手或暂停恢复原尺寸，离屏导出始终使用原尺寸。表面以无损 PNG data URL 嵌入合成文档，无逐帧主进程 IPC。内置字体槽等字体和图片解码完成即可实时切换，普通文档仍保留空沙箱和位图合成等待。播放头按起播时钟追帧，拖动时只保留最新请求。

---

## 五、统一渲染、代理与双导出管线

Linetest 以**双模同核、单合成器**同时兼顾实时预览流畅度与 4K 逐帧导出精确性：

1. **两阶段确定性求值（`scene-runtime`）**：
   - `prepareScene`：在素材或文本变更时一次性固化词对齐、代码跨步分词配对（Shiki）、图节点布局（Dagre）、固定种子手绘路径与横竖双画幅字幕分屏表（`paginateSubtitle`），缓存至 `.linetest/prepared/`。
   - `evalFrame(frame)`：仅依据整数帧号、视口尺寸与准备态纯函数求值；ESLint 静态禁止 `Math.random`、`Date.now`、`new Date`、`performance.now`、`crypto.randomUUID` 等一切非确定性源。
2. **实时预览与 720p 短 GOP 代理**：
   - Web Audio API 以人声旁白为主时钟换算帧号驱动画布。
   - 导入视频由后台纯 LGPL FFmpeg 生成 `.linetest/proxies/` 720p 短 GOP 代理与源帧映射索引（v2 含 `proxySha256` 校验与损坏自愈）；渲染层经 `linetest-media://proxy/<assetId>?g=<n>` 流式取帧，代理不可用或解码失败时上报并回退原件，陈旧帧沿用上限 1 秒。
3. **离屏精确导出双管道**：
   - **主路径（纯 LGPL FFmpeg）**：主进程驱动离屏窗口两阶段同步提交（`prepareSceneFrame` → `webContents.on('paint')` 屏障 → `commitPreparedScene`），按帧将原始 BGRA 像素经有界异步队列送入 `ffmpeg`（macOS VideoToolbox / Windows Media Foundation `h264_mf` / 兜底 `mpeg4`），异常时自动无缝回退 PNG 管道；支持纯包装层 ProRes 4444 透明 `.mov` 导出与 EBU R128 `-16 LUFS` 响度归一化。
   - 4K 及以上的纯 SVG 帧由离屏窗口用 `CanvasDrawElement` 在准备阶段生成整帧绘制记录，同步提交时覆盖原尺寸画布，避免推拉叠化时合成层超出分块内存而漏画。内嵌 HTML 和可编程画布槽位沿用各自的提交路径。
   - **MP4 编码参数**：macOS 用 `h264_videotoolbox -q:v 65` 按质量编码，平均码率随画面复杂度变化。Windows 用 `h264_mf` 按画幅设置目标码率。两端均用导出参数试编码一帧，失败时回退 `mpeg4 -q:v 3`。
   - MP4 小体积模式保留画幅、帧率与混音。按 4K、1080p 和更低分辨率分别取 8、3、2 Mbps，超过 30 fps 时乘 1.5。macOS 用作码率上限并将质量调至 50，Windows 用作目标码率，MPEG-4 回退使用 `-q:v 6`，WebCodecs 使用中等质量。文件大小随内容变化。
   - **兜底路径（WebCodecs + Mediabunny）**：无可用 FFmpeg 时经离屏 WebCodecs 编码封装 MP4；全画幅纯 `canvas2d` / `three` 场景支持 `VideoFrame` 直通。
   - **全链路混音一致**：Web Audio 预览、FFmpeg 导出与 WebCodecs 导出共用同一份 `audioIntervals`、轨道静音/独奏/增益、淡入淡出、循环相位与人声闪避语义。
   - **成片响度**：编码前用 `ebur128` 完整测量混音的综合响度与真峰值，再对整片施加同一个固定增益，不使用会边播边调音量的单遍 `loudnorm`。预计真峰值超过 -1.5 dBTP 时才用 `alimiter` 处理瞬时峰值；静音、极弱底噪和不足一个测量块的短音频不放大。WebCodecs 回退同样是固定增益，但只按近似响度和采样峰值计算。
   - **成片音轨长度**：FFmpeg 在混音和可选响度归一化后，按输出帧数与有理数帧率换算目标采样数（48 kHz），用 `apad` 补尾部静音、`atrim` 截去超长部分，再用 `asetpts` 按样本序号重建连续时间戳。没有可混入的音频时仍只导出画面。
   - **导出回执**：`verification.durationSec` 与 `audioDurationSec` 分别取自 ffprobe 的视频流和音频流时长。`durationDriftMs` 是两者的绝对差，超过 100 ms 时告警，不代表播放中的音画偏移。缺少音轨时省略音轨时长与差值。流时长无法测量时告警，不用容器总时长或整体解码进度代填。
4. **创作模板、画件、风格包与界面复刻（`html` 运行时）**：
   - 个人创作模板使用独立的 `SKILL.md` 目录，选用时将文字副本写入作品，供导演按需读取。
   - `TemplateRegistry` 管理内置和个人画件与风格包，支持画件离屏首帧缩略图缓存、个人风格保存与声明式 `.ltpack` 安全导入导出。
   - `html` 运行时经无 DOM 白名单净化器剥离脚本、外部资源与非确定性 CSS，支持 `opaqueBackdrop: false` 透明叠层（配合 ProRes 4444 透明通道与前景盒构图避让）、`@scope` 隔离、CSS 锚点光标、`cameraSequence` 镜头序列与排版/遮挡诊断。

---

## 六、作品与课程目录模型

每个作品是磁盘上的开放文件夹，**真资产与可重建派生缓存彻底分离**：

```text
<work-folder>/
├── linetest.json           # 作品唯一事实源（时间轴、片段、锚点、定稿锁、变量、精华版、素材指纹）
├── scenes/                 # 已接受的自定义纯帧画面源码（*.ts）
│   └── .staging/           # 待审自定义画面暂存区（接受转正，拒绝/撤回自动清理）
├── assets/                 # 随作品归档的媒体（captures / generated / imported）
│   └── 参考图/             # 首次查询素材大纲或代理写入时创建，图片和视频可直接按本地素材导入
├── snapshots/              # 整片命名历史快照
├── exports/                # 导出成片、透明包装层、字幕、封面与发布文案
└── .linetest/              # 派生缓存（整体删除后重开作品可 100% 自动重建）
    ├── index.sqlite        # SQLite 索引（出处反查、对话与修改卡、任务队列）
    ├── analysis/           # 素材理解结果（镜头、质量、构图、转写，可经全局缓存跨作品复用）
    ├── prepared/           # 画面准备态固化快照
    ├── proxies/            # 720p 短 GOP 预览代理、帧索引与波形峰值
    └── tts-cache/          # 单句配音内容寻址缓存
```

**多集课程工作区**采用零侵入向上包裹：`<course-folder>/linetest-course.json` 记录课节列表与共享风格模板，各课节子目录仍是标准独立作品；全局偏好与服务凭据只存于 `~/.linetest/config.json`（权限 `0600`，原子 `rename` 写入，不使用系统钥匙串），绝不写入作品目录。

---

## 七、ACP 智能体宿主与内置导演

Linetest 作为标准 **ACP（Agent Client Protocol）客户端宿主** 运行在主进程 `agent/` 层，同时支持两类导演通路：

1. **外部本机智能体**：经官方 `@agentclientprotocol/sdk` 对接 Codex、Claude、Pi、OpenCode、Gemini 或自定义命令，在 `session/new` 通过内置极薄 `stdio` MCP 桥（`acp-bridge`）注入当前作品专用的 18 个核心视频工具与启用的插件工具。
2. **第一方随包内置导演（`builtin`）**：基于精确版本的 `@earendil-works/pi-ai@1.9.0` 与 `@earendil-works/pi-agent-core@1.9.0` 打包为约 2.5 MiB 单文件 ESM，在独立 Electron `utilityProcess` + `MessagePort` 中运行（零磁盘文件读写权限、清空敏感环境变量、仅允许向用户配置模型端点发请求）。支持多厂商账号池、分角色模型路由（主模型 / 视觉模型 / 同账号备用模型）、无损跨厂商切换、运行中插话、Prompt Cache 稳态压缩、默认开启且受 SSRF 保护的联网查证（`web_search` / `web_fetch`），以及托盘防休眠、同作品多对话并行与多作品后台运行池（Level 1–3）。构建期经 `scripts/lib/bundle-builtin-worker.mjs` 强制全量依赖许可闸门（11 个第三方包与 3 项内嵌许可，零 GPL / Mbed TLS 豁免）。
3. **安全围栏与对话主导审阅**：
   - 外接智能体负责命令沙箱。宿主按真实路径拒绝结构化改写作品清单、索引及 Pi 配置，禁止读写凭据配置。普通文件可在作品外读写，宿主工具仍按各自的授权范围执行。详见 [ADR-0009](adr/0009-acp-permissions.md)。
   - 所有时间轴与画面修改均以修改卡或整片方案卡呈现，支持零污染内存投影试看、定稿锁拦截与按卡撤销。详见 [ADR-0007](adr/0007-conversation-first-review-cards.md)。

---

## 第三方依赖与开源协议边界

> 本节为 Linetest 第三方依赖选型、开源协议边界与禁用红线的权威说明。随包模型许可另见 [THIRD_PARTY_NOTICES.txt](../../apps/desktop/resources/composition/THIRD_PARTY_NOTICES.txt)。

### 全栈基础与工程工具链

| 层级 | 选定方案 | 说明 |
|---|---|---|
| **运行时与包管理** | Node 24 LTS + `pnpm@10` Workspace + TypeScript 5.9 (`strict`) | 与 Electron 内置 Node 对齐，免原生编译直接使用 `node:sqlite` |
| **桌面外壳与构建** | Electron 45+ + `electron-vite` + `electron-builder` | 主进程、工具桥、Preload、主界面与离屏窗口统一构建 |
| **界面、主题与图标** | React 19 + `react-router`（`MemoryRouter`）+ CSS Modules + 双主题语义 CSS Token + Hugeicons | 内存路由不改动主帧文件 URL；界面主题与视频成片主题严格隔离 |
| **质量与架构门禁** | `vitest` + `eslint` (`typescript-eslint`) + `prettier` + `scripts/check-boundaries.ts` | 通过 `pnpm check:local` 纯本地一键执行；`vitest.config.ts` 默认隔离 `LINETEST_CONFIG_DIR` |

### 复用的成熟开源组件（商业友好协议）

| 子领域 | 采用方案 | 协议 | 职责与集成防坑规范 |
|---|---|---|---|
| **ACP 与工具桥** | `@agentclientprotocol/sdk` + `@modelcontextprotocol/server` + `zod` + `shell-path` | Apache-2.0 / MIT | 标准 ACP 宿主、内置 `stdio` 工具桥参数校验与 JSON Schema 转换、补齐登录 Shell `PATH` |
| **内置导演与适配器** | `@earendil-works/pi-ai@1.9.0` + `@earendil-works/pi-agent-core@1.9.0`（单文件 Worker）；`pi-acp` + `codex-acp`（外部 ACP 适配器） | MIT / Apache-2.0 | 第一方内置导演打包为单文件 `utilityProcess` Worker（剥离 AWS / GCP 云 SDK，构建期逐包校验 11 个第三方包与 3 项内嵌许可，零 GPL / Mbed TLS / `quickjs-wasi` 豁免）；`pi-acp` 与 `codex-acp` 仅服务外部本机智能体通道 |
| **桌面端内存路由** | `react-router` | MIT | 仅使用 `MemoryRouter` 管理页面切换，不触碰主帧 `file://` URL |
| **代码块平滑演进** | `shiki` + `@shikijs/magic-move/core` | MIT | 仅在 `prepare` 阶段生成跨步 Token 配对表并固化，按帧位移由 `scene-runtime` 求值 |
| **架构图与流程布局** | `@dagrejs/dagre` | MIT | 准备阶段计算节点坐标与连线路由快照，交由 SVG 原语按帧绘制 |
| **弹簧、缓动与形变** | `popmotion` (`spring`) + `d3-ease` + `flubber` | MIT / BSD-3 | 使用 `spring(opts).next(tMs)` 跳帧采样，严禁自动播放 `animate()` |
| **公式与手绘圈注** | `katex` + `roughjs` + `perfect-freehand` | MIT | 离线公式排版；`roughjs` 固定非零 `seed` 并禁用非确定性填充 |
| **构图检测推理** | RTen WASM + YuNet + NanoDet-Plus + PP-OCRv5 mobile det | MIT / Apache-2.0 | 离线单线程 WASM 推理（模型固定 SHA-256，见随包声明）；构建期仅对该产物放行 Rust 标准库 `Unicode-3.0` |
| **本机离线语音推理** | 自编纯净 `sherpa-onnx`（禁用 `espeak-ng` / `piper-phonemize`） | Apache-2.0 | 懒启动常驻子进程（5 分钟空闲回收、`AbortSignal` 强杀），支持本机推荐模型断点下载与外部目录只读登记；打包前经 `scripts/verify-speech-runtime.mjs` 强制核验零 GPL / `espeak` 依赖 |
| **解码、代理与导出** | 随包纯 LGPL 构建 `ffmpeg / ffprobe`（含静态 `dav1d` BSD-2-Clause）+ `mediabunny` | LGPL-2.1 / BSD-2-Clause / MPL-2.0 | 纯 LGPL 构建禁止 GPL/nonfree；打包前经 `scripts/verify-ffmpeg-bundle.mjs` 强制校验许可证与动态库导入表 |

### 明确排除项（许可证红线）

- **排除 Remotion**：商业许可限制包装为派生视频软件分发，且存在按次渲染计费条款。
- **排除 GSAP**：自定义许可对可视化动画编辑工具有额外商业授权限制。
- **排除启用 `--enable-gpl` / `--enable-nonfree` 的 FFmpeg 构建**：严防 GPL 传染与不可再分发条款；详见 [ADR-0006](adr/0006-lgpl-ffmpeg-and-license-boundary.md)。
- **排除 `elkjs`（含 GPL-3.0 选项）与 `waveform-data`（LGPL-3.0）**：统一由上述 MIT 方案替代。
- **不随包分发受限商业 SDK 适配器**（如 `claude-agent-acp`）：仅允许用户在检测到本机 CLI 后按需安装至私有目录。
