# Linetest（线拍）技术架构文档

## 一、ACP 智能体宿主与内联交互架构

Linetest 本身作为 **ACP（Agent Client Protocol）客户端宿主** 运行在 Electron 主进程中，直接拉起并托管用户本机已安装、已登录的编程智能体（如 `opencode acp`、`claude-agent-acp`、`codex-acp`、`gemini --acp` 等），不内置大模型、不绑定单一厂商私有 SDK。没有本机智能体的用户使用随包的内置导演（同样经 ACP 接入，使用用户自备的模型 Key），见第八章。

### 1.1 通信拓扑

```text
[ 渲染进程 · 右侧独占富交互对话流 + 中上预览窗点选/框选 ]
        │  ▲
        │  │ Electron IPC（只读作品快照 / 内联修改卡 / 权限确认卡 / 微调参数回写）
        ▼  │
[ Electron 主进程 · AcpHostManager（基于官方 @agentclientprotocol/sdk） ]
   ├── 1. stdio NDJSON ────▶ 本机 ACP Agent 子进程（标准 JSON-RPC 2.0 双向流）
   ├── 2. requestPermission ▶ 路径与操作策略拦截器（沙箱白名单 + 敏感操作挂起确认）
   └── 3. 本地 IPC Socket ◀── 内置极薄 stdio 工具桥（经 session/new.mcpServers 自动注入）
                                  └── 暴露当前作品专用的视频语义工具集
```

### 1.2 核心接入策略

1. **单一标准 ACP 通道**
   - 直接采用官方 `@agentclientprotocol/sdk` 建立 `stdio` 上的 NDJSON 连接，启动时完成 `initialize` 握手，读取 `agentCapabilities`（识别是否支持 `image` 视觉输入、会话恢复方式 `loadSession / resume` 及动态配置项）。
   - 右侧「智能体通道」可自动探测 Codex、Pi、Claude、OpenCode 或 Gemini，也可指定命令与逐行参数。主进程合并当前与登录 Shell 的 `PATH`、本机安装目录，支持直接运行 JS 入口。切换通道时先回收旧会话，保留作品与待审卡，下次发送消息时启动新会话。
   - **随包内置开源适配器与私有目录按需托管**：构建阶段将纯 JS 单文件开源适配器 `codex-acp`（Apache-2.0）与 `pi-acp`（MIT）打包至 `extraResources/acp-adapters/`，用户本机只要已安装 `codex` / `pi` CLI，无需额外安装全局 npm 包即可经 `ELECTRON_RUN_AS_NODE=1` 自动接管；对于依赖受限商业许可 SDK 的 `claude-agent-acp`，不随软件分发，当检测到本机已安装 `claude` CLI 时，由用户在设置页一键原子安装至 `<configDir>/agents/claude/` 私有目录，启动时自动注入 `CLAUDE_CODE_EXECUTABLE` 指向本机 `claude` CLI，解析优先级为「系统全局 > 应用私有托管 > 应用随包内置」，且仅在检测到本机对应 CLI 时才标记为可用。

2. **多模态上下文输入（指哪改哪）**
   - 用户在预览窗点选元素、框选画面局部，或在时间轴拖选区间时，渲染进程采集结构化上下文（片段 ID、元素语义 ID、归一化框选坐标）及当前帧 PNG 截图。
   - 发送消息时，`AcpHostManager` 组装标准 ACP `session/prompt` 请求，同时携带结构化文本块与原生 `image` 内容块发往智能体。

### 1.3 业务工具注入机制（`session/new` 内置工具桥）

ACP 标准协议负责会话生命周期、流式消息、文件/终端代理与权限审批；Linetest 特有的视频领域能力通过 `session/new`（及会话恢复请求）中的 `mcpServers` 字段自动注入给当前会话：

- **固定采用内置 `stdio` 桥接**：并非所有 ACP 智能体均支持 HTTP 模式的工具端点（部分智能体遇到未声明支持的传输类型会直接拒绝建立会话），而 `stdio` 是所有合规 ACP 智能体必须支持的基础传输。
- **零配置无感运行**：Linetest 利用 Electron 自带运行时（`ELECTRON_RUN_AS_NODE=1`，打包保留 `RunAsNode` Fuse）启动基于 `@modelcontextprotocol/server` 的随包极薄桥接入口，携带当前作品会话的一次性短时令牌，经本地 Unix Domain Socket / Named Pipe 连回 Electron 主进程。
- **Pi 适配器**忽略 `session/new.mcpServers`。宿主为其指定独占临时工作目录，在其中写入 `.pi/mcp.json` 与启动脚本。脚本信任此私有目录，关闭内置文件工具和扩展发现，仅加载 Pi 的内置 MCP 支持并放行 Linetest 全量视频工具与当前启用的插件扩展工具。作品内的 `.pi` 不参与启动，会话关闭或握手失败均回收私有目录。
- **导演提示词与技能（按需读取，保持上下文干净）**：导演的专业知识全部放在随包技能包 `skills/linetest-director/`，宿主只读取、不内嵌。技能遵循 Agent Skills 格式（frontmatter 含 `name` 与 `description`），按题材（口播、vlog、新闻、产品、技术讲解、课程）与能力（时间轴基础、画面包装、自定义画面、界面复刻、配音与声音、竖屏、录屏演示、出片检查）拆分，查表类资料放在各技能的 `references/`。智能体通过 `read_skill` 工具读取：不传参数返回技能目录（每行“名称：描述”），传 `name` 返回正文与参考文件清单，再传 `file` 返回参考文件（只接受该技能目录内的 Markdown，拒绝穿越、软链接与硬链接）。动态技能 `style-packs` 由风格套件注册表生成。用户可在 `<configDir>/skills/linetest-director/<名称>/SKILL.md` 覆盖或新增技能，旧版 `<configDir>/skills/linetest-video-director/custom/*.md` 兼容为用户技能。
- **注入的提示词只有三类**，文字都在 `skills/linetest-director/prompts/`，由负责人撰写：
  - 内置导演：`system.md` 填入技能目录后写成私有 Pi 配置目录的 `SYSTEM.md`，替换 Pi 默认的编程助手提示（约 1,400 字符）；首轮不再附带引导。
  - 外部智能体（Codex、Claude、Gemini、OpenCode、本机 Pi 与自定义命令）：系统提示由各家自带，宿主只在新会话首轮附带 `first-turn.md`（约 150 字符）。
  - 权限档位：`permission-approval.md` / `permission-auto.md`，首轮及档位变化时附带一句。
  提示词文件缺失时回退为代码内极简兜底并记录警告，不阻断会话。
- **15 个核心视频工具 + 插件扩展工具**：工具清单（名称、说明与精简后的输入结构）总量受预算测试约束不超过 15,000 字符（当前 14,414）。`tools/list` 只展示参数名、浅层类型与关键参数说明，执行时仍按完整契约严格校验，参数错误返回中文字段级提示。用 `kind` / `mode` / `source` 区分的工具按判别联合实现：
  1. **读取与检查**：`get_work_outline`（作品概况，`includeAssets` 附素材、配音配置与插件）、`inspect_clip`（片段详情、源码与出处，三种用法互斥）、`inspect_asset`（素材理解与原片抽帧）、`search_assets`（按台词检索转写）、`read_skill`（技能目录与正文）。
  2. **画面检查**：`preview`（`frames` 按帧抽检与排版问题，`storyboard` 胶片总览，`video` 临时小样；均支持 `cardId` 待审卡内存投影）。
  3. **提案（全部经 `editor.propose` 输出修改卡，受定稿锁保护）**：`propose_timeline_edit`（结构化命令，含特效与转场）、`propose_scene`（`primitive` / `template` / `refresh_templates`）、`propose_custom_scene`、`propose_narration`（`text` / `synthesize`；只传一个片段且未显式传 `syncVisualTrack` 走单句重配，其余走批量合成与声画联动）、`propose_auto_edit`（`talking_head_cut` / `vlog_montage` / `portrait_reflow` / `silent_pacing` / `trim_capture_idles` / `audio_package` / `storyboard_draft`）、`add_media`（`plugin` / `generate`）。`talking_head_cut` 传 `replaceClipId` 时原位替换原片：同批移除原片与配套原声（`remove_clip` 的 `closeGap: false` 关闭主画面轨默认补位），再按剪后时长跨轨平移后续片段与批注；锚点依赖被删片段、存续转场两端位移不一致或涉及定稿锁时整卡拒绝；修改卡在现有审阅条件 JSON 中固化时间轴基线，接受或试看前不一致即要求重新制卡。所有提案支持 `supersedesCardId` 取代旧卡，`withdraw_change_card` 主动撤回待审卡。
  4. **交付**：`export`（`preflight` / `subtitles` / `video`，输出限定在作品 `exports/`）。

- **登记图片**：宿主仅按素材 ID 查找登记项并核验外部原件指纹，智能体不能指定文件路径。静态图不依赖后台分析，`inspect_asset` 忽略 `frameAtSec`，在独立图片块中返回白底 JPEG（长边最多 2000 像素，不放大），摘要 `imageSize` 保留原始像素尺寸。内置纯文本模型沿用工具图片省略提示。待审与已接受片段的抽帧、分镜和自定义画面试跑均支持经核验的外部登记图片。

### 1.4 安全围栏与自定义画面暂存沙箱

主进程统一拦截智能体的 `session/request_permission` 请求及客户端托管的 `fs/*`、`terminal/*` 调用，所有路径均先经真实路径规范化（解析软链接，防止 `..` 目录穿越；无法静态解析出明确路径的一律视为未知路径拒绝）：

| 智能体请求的动作 | 宿主拦截策略 | 用户侧表现 |
|---|---|---|
| 读取作品关联的示例源码/数据文件 | 白名单内自动放行（只读） | 无打扰 |
| 直接修改 `linetest.json` 主清单或锁状态 | **硬性拒绝**，返回错误提示其改用 `propose_*` 工具 | 主作品零误改 |
| 访问作品目录与已授权源码目录之外的路径（含 `~/.linetest/config.json`） | **硬性拒绝** | 严守本机隐私与凭据边界 |
| 在作品 `scenes/.staging/` 编写自定义画面组件 | 允许写入暂存候选文件，宿主校验后自动包装为新候选版本提案 | 对话流弹出内联修改卡，接受则移入正式 `scenes/`，拒绝即无损清理 |
| 请求执行命令或需人工确认的操作 | 按权限档位决定：`approval_required`/`auto_accept_edits` 挂起确认卡，`auto`/`full_access` 自动放行 | 创作者可在输入栏底部 4 档权限器实时切换 |

- **4 档权限模式（`agentPermissionMode`，持久化于 `~/.linetest/config.json`，默认 `approval_required`）**：支持在右侧输入框底部切换「逐项审批 / 自动接受编辑 / 自动模式 / 完全访问」。开启自动接受后，无定稿锁冲突的修改卡由宿主按标准接受流水线自动落盘并保留审计卡片与撤销栈；任何档位下定稿锁（`blocked_by_lock`）及 `linetest.json` / `.linetest/` / 作品外路径硬拒绝红线始终不可绕过。

### 1.5 右侧对话流的内联交互映射

右侧面板独占全高空间，除常规流式文本与思考折叠块外，四类交互卡片直接内联在对话流中闭环：

1. **内联修改卡（含关键参数微调控件、短 ID 与取代/撤回）**：由 `propose_*` 工具或 `scenes/.staging/` 候选生成，每张卡在标题栏与导演回执中统一展示 `#` 加 `cardId` 前 8 位短 ID。支持一键前后对比试看、单独接受/拒绝，并将本次提案的核心参数（如放大倍率、持续时长、倍速、主题配色）渲染为卡内滑块或选择器——用户拉动滑块时直接更新待定补丁并实时刷新预览，满意后点「接受」一次性落盘。导演自检返修时通过 `supersedesCardId` 取代旧卡或调用 `withdraw_change_card` 主动撤回后，旧卡折叠为一行灰色可展开审计记录（不显示接受/拒绝按钮），且不再计入「全部接受 (N)」。
2. **权限确认卡**：对应挂起的 `session/request_permission`，用户点击按钮后将所选 `optionId` 回传智能体继续执行。
3. **结构化澄清卡**：对应智能体发出的 `elicitation` 表单/多选请求，直接渲染为对话内点选卡片。
4. **会话配置栏**：读取 ACP 会话返回的 `configOptions`（可用模型、思考深度档位、执行模式），映射在右侧输入框底部的快捷切换条中。

---

## 二、仓库结构、单向依赖与工作台双主题架构

### 2.1 仓库目录拓扑

采用 `pnpm workspace` 切分为职责边界严密的模块：

```text
linetest/
├── AGENTS.md                   # 仓库开发铁律与导航入口
├── docs/
│   ├── PRODUCT-SPEC.md         # 产品规格
│   ├── ARCHITECTURE.md         # 技术架构
│   └── CODING-STANDARDS.md     # 代码规范
├── scripts/
│   ├── check-boundaries.ts     # 包间依赖方向与公开导出门禁
│   └── check-local.mjs         # 本地一键全量检查
├── packages/
│   ├── contracts/              # 权威契约层（Zod Schema + 纯 TS 类型，零业务实现）
│   ├── core/                   # 纯领域内核（时间轴、60,000 Tick、语义锚点拓扑、命令撤销、修改卡投影）
│   ├── scene-runtime/          # 确定性画面运行时（prepare + evalFrame、内置视觉原语、镜头与光标特效栈）
│   └── plugin-sdk/             # 插件扩展契约（素材源、生成模型、语音对齐、原语包）
├── apps/
│   └── desktop/                # Electron 桌面应用（唯一装配根）
│       └── src/
│           ├── main/           # 主进程：作品读写、node:sqlite 索引、AcpHost、PluginHost、任务队列、FFmpeg
│           ├── acp-bridge/     # 随包内置 stdio 工具桥
│           ├── preload/        # 窄安全桥接层（contextIsolation: true）
│           ├── renderer/       # 主窗口：三列传统剪辑台 UI + 右侧全高富交互对话流
│           └── offscreen/      # 隐藏离屏窗口：抽帧排版溢出检查 + 4K 逐帧确定性渲染出口
└── native/
    └── mac-capture/            # macOS 单窗口纯净采集工具（Swift + ScreenCaptureKit）
```

主窗口以 `renderer/index.ts` 挂载 React。应用层 `app/` 使用 React Router 的 `MemoryRouter`，欢迎页、工作台和四个设置分区的切换均保留主帧文件 URL，IPC 继续按原入口鉴权。打开或关闭作品时，快照只重定向欢迎页与工作台。设置页根据最新快照决定返回目的地。播放头、选中片段和提词器开关按作品目录与作品 ID 保存于当前窗口，换作品时复位。

页面放在 `pages/`，按公开入口组合 `features/` 中的资源、预览、时间轴和智能体面板。不同功能域独立，只依赖本域或 `shared/` 的视图模型、快照订阅、样式和控件。应用层只经页面公开入口组装路由。源码和样式的引用方向由 `scripts/check-boundaries.ts` 检查。

### 2.2 单向依赖铁律

- `contracts` 不依赖任何内部包；
- `core`、`plugin-sdk`、`scene-runtime` **仅允许依赖 `contracts`**（`core` 零 DOM / Node FS / Electron 依赖；`scene-runtime` 同时运行在主预览与离屏窗口，零 Electron 主进程依赖）；
- `desktop/renderer` 仅允许导入 `contracts` 与 `scene-runtime`，访问系统能力与可变状态必须经固定 `preload` 方法；
- 跨包访问一律走 `package.json` 声明的公开 `exports`，禁止相对路径穿透包内部实现。

### 2.3 工作台双主题系统与成片画面隔离

- **工作台双主题切换**：界面采用高密度专业剪辑台视觉体系，内置**暗黑科技风（`dark`，默认）**与**白天明亮风（`light`）**两套完整语义化 CSS 变量 Token（支持手动切换或跟随系统 `system`，偏好持久化于 `~/.linetest/config.json`）。所有工作台面板、时间轴、对话卡片与控件均通过语义 Token 着色，严禁硬编码颜色值。
- **工作台主题与视频成片主题严格隔离**：预览窗与离屏窗口内的 `scene-runtime` 成片画布拥有独立的作用域与配色上下文，其背景、文字与原语配色完全由作品 `linetest.json` 自身定义，**绝不随用户切换软件界面的白天/暗黑模式而发生改变**，确保任何界面主题下所见皆与导出成片一致。

### 2.4 桌面生命周期

- 更新源或渠道变更后，主进程取消在途检查并清空旧发布信息。下载入口只打开当前检查确认的发布链接。GitHub 发布页和下载受仓库路径约束，下载另可使用 GitHub 官方附件域名。通用稳定渠道忽略预发布清单，发布说明最多保留 8,192 字符，清单最多接受 64 个 `files` 条目。
- 回首页、切换作品或课节、打开或关闭课程以及从托盘打开最近作品时，主进程在释放当前作品前统一检查导演回合、待回应的权限或请求、导出队列和录屏（含倒计时）。有中断风险时默认「留下」。等待原生确认框期间释放生命周期队列，用户确认后重新入队，仅在原作品实例仍打开时执行。待审修改卡随会话保留，代理与素材分析在重开时检查缓存并补做。
- 录屏中系统激活仅恢复拍摄条。托盘快速录屏会先关闭当前的顶栏弹窗。后台通知由主进程限时持有，点击导出通知时重新确认成片仍为普通文件。导演的失败或中断回合不提示完成。
- 用户自定义导演技能放在 `<configDir>/skills/linetest-director/`，作为技能目录中的条目按需读取，不再注入首轮。创建和打开技能目录时分别检查路径身份。

---

## 三、预览与导出的统一渲染合成管线

解决「预览要 60fps 流畅拖动」与「4K 导出要逐帧精确、零掉帧」的矛盾，实行**双模同核、单合成器**设计：

1. **「准备固化 + 纯帧号抽帧」两阶段铁律**
   - **准备阶段（`prepareScene`）**：代码跨步分词配对、字体宽高测量、图节点自动布局、固定种子手绘路径与**横竖双画幅字幕分屏表（`paginateSubtitle`）**在输入变更时计算一次并固化快照（当前准备快照格式 `version: 5`）；
   - **抽帧阶段（`evalFrame(frame)`）**：所有视觉原语、自定义画面组件、字幕分屏查表、镜头推近、平滑重绘光标与转场只接收整数帧号 `frame`（及视口尺寸）纯函数求值；严禁使用随机数、挂钟时间或不受控自动过渡动画。
   - **字幕按词自动分屏与导出一致**：`scene-runtime` 导出纯函数 `paginateSubtitle`，供 `prepareWorkScenes` 固化画面字幕与主进程 `subtitle-exporter.ts` 导出 SRT/VTT 共用，保障外挂字幕与画面分屏逐屏一致（涵盖 `cinema`、`pill` 与 `bar` 三种样式，`bar` 同时保留当前屏内逐词高亮）：
     - **宽度与行数预算**：横屏 `16:9` 每屏上限 `24 em`（以中文字宽计）、竖屏 `9:16` 上限 `13 em`，英文与数字按 `textEm` 折算字宽；每屏最多 `2` 行，超出即切入下一屏；
     - **切分优先级与原子保护**：优先在显式换行与句末标点（`。！？；.!?;`）切分，其次在句中标点（`，、：,:`）和空白处切分，最后才按字宽均衡硬切；英文单词与数字（含小数、版本、比值与百分比）视作不可拆原子，绝不拦腰截断；跨屏拆开的 `**关键词**` 高亮标记在相邻两屏各自闭合；
     - **时间对齐与最短时长**：存在词级时间戳 `words` 时每屏起止对齐到词边界，缺失词表（如静音自动排时）时按各屏可见字数比例连续分配片段时长；短于 `0.8 秒`（`48,000 ticks`）的屏自动与相邻更紧凑的屏合并，避免闪屏；
     - **最小可读字号与双语副文**：1080p 基准下字幕主行最小字号不低于 `40px`（`SUBTITLE_MIN_FONT_RATIO = 40 / 1080`，横竖屏及 720p/4K 均按画幅短边等比换算），宁可多切一屏或自动折为两行也不压扁字号；双语 `secondaryText` 按主字幕屏数同步切分，标点子句数匹配时按标点对齐，否则按字数比例与词边界切分。
2. **实时预览路径（流畅优先）**
   - 以 Web Audio API 播放人声旁白作为主时钟，实时换算当前帧号驱动 `scene-runtime`；
   - 外部视频图层在导入时由后台 `ffmpeg` 生成 **720p 短 GOP 代理文件** 并建立帧索引；预览经脱离文档的静音 `<video>` 按 Range 流式读取 `linetest-media://proxy/<assetId>`（代理未就绪时回退 `linetest-media://asset/<assetId>` 原件），按索引把原件时间换算为代理帧区间中点 seek 后绘入画布，并按原件宽高回报尺寸。
   - **媒体协议**：每个新建解码器的 URL 追加递增加载代数 `?g=<n>`，绕过 Chromium 媒体缓存对 `no-store` 的忽略；协议所有非 2xx 响应体为空，错误原因只放在 ASCII 响应头 `X-Linetest-Media-Error`（已经 `Access-Control-Expose-Headers` 暴露）。
   - **解码器状态机**（`video-frames.ts`）：`loading → ready → failed / disposed`。`loadeddata` 之后收到 `error` 立即进入 `failed`：清空 `src` 并 `load()` 停止 Range 请求、清空帧缓存、中止在途 seek。解码器池（`useMediaFrames.ts`）驱逐失败解码器；原件不可读时按 1 秒→30 秒指数退避重建，seek 超时直接驱逐、下次以新代数重建。快速拖动时残留的过期 `seeked` 事件会再等一次或重发 seek（最多 `STALE_SEEK_RETRIES = 2` 次），仍未解出当前帧才报错。原件模式与离屏 WebCodecs 导出 seek 时向后微移 `VIDEO_SEEK_NUDGE_SECONDS = 0.0001` 秒：Chromium 把 `currentTime` 截断到整微秒、帧时间戳却就近舍入，循环小数帧起点（如 30 fps 的 F860）会落到前一帧；微移后与 FFmpeg `-ss` 导出取到同一帧。
   - **陈旧帧上限**：`useSceneFrame` 在新帧未到时沿用上一帧，但同一帧请求（场景 + 帧号）最多沿用 `STALE_FRAME_HOLD_MS = 1000` 毫秒，超时改画占位，避免解码挂起时长时间停在错误画面；连续拖动因每次请求不同帧而不会闪占位。
   - **代理索引 v2 与自愈**：索引可选记录代理内容 `proxySha256`。每个会话首次使用时校验代理内容哈希（按五元组身份缓存、在途去重），结果分四类：`ok`；`changed` 复查一次；`corrupt` 删除并重新生成（最多重试 1 次，再损坏标记 `failed`）；`transient`（`EMFILE` / `EACCES` / `EIO`）标记 `failed` 但保留文件，`PROXY_TRANSIENT_RETRY_MS = 15000` 后重试一次。无 `proxySha256` 的旧索引走不消耗重试次数的升级路径。渲染层解码代理失败时经 IPC `reportProxyDecodeFailure({ assetId, sourceSha256 })` 上报（渲染层按就绪修订去重、主进程按素材在途去重）：哈希不符则重新生成，哈希一致则标记 `failed`（「代理无法在预览中解码」）并回退原件。
3. **离屏导出与抽帧质检路径（精确优先，绝不采用实时播放录屏）**
   - 主进程驱动 `offscreen` 离屏 Chromium 窗口按 `frame = 0, 1, 2 ... N` **逐帧步进求值**（静止画面未触发新 `paint` 时按工程帧号主动复用上一完整帧，防止静止停顿被截短）；
   - **FFmpeg 原始像素零 PNG 极速管道与自动回退**：
     - 当纯 LGPL FFmpeg 可用且离屏光栅化器支持原始位图提取（`captureRaw`）时，默认走 `ffmpeg-raw-bgra` 极速路径：直接以 `NativeImage.toBitmap({ scaleFactor: 1 })` 输出原始 BGRA 像素并经 `-f rawvideo -pix_fmt bgra -s WxH -r fps -i -` 管道送入 FFmpeg（仍沿用同等 `h264_videotoolbox -q:v 65` / `mpeg4 -q:v 3` 编码档位、`-pix_fmt yuv420p`、`audioArgs` 混音与 `+faststart` 封装，不降低画质、不改变像素语义）；
     - **离屏页两阶段确定性 `paint` 同步、表面就地挂载与静止帧去重**：自定义 `canvas2d` / `three` 画面编译源码按路径一次性上传至离屏页缓存（`loadCompiledScene`）；离屏光栅化器（`capture` 与 `captureRaw` 两条路径共用）严格拆分「阶段 1 `prepareSceneFrame`（无 DOM 副作用：图片预解码并保活至提交、字体就绪、`SurfaceHost` 离屏绘制与逐像素/HTML 变化检测）→ 主进程挂接 `webContents.on('paint')` 屏障 → 阶段 2 纯同步 `commitPreparedScene`」两阶段提交，等待 Viz 真实交付本帧后再读出像素（`setFrameRate(240)`，无变化帧直接复用缓存，极少数不同 HTML 产出同像素时 1500ms 兜底 `capturePage`），彻底消除旧 `2×rAF + capturePage()` 在多帧拼图抽检（`inspect_frames`）、PNG/WebCodecs 回退及重场景切幕处的重复前一帧竞态与 Stage 1 残留 `paint` 误匹配；不含 `<use>` 隐私模糊的表面层同时跳过逐帧 `toDataURL('image/png')` 与二次 `composeFrame`，在离屏页内复用既有 SVG `<foreignObject><canvas>` 槽位，连续动态表面帧按完整 `Uint32Array` 逐像素比对去重并直接复写缓存的 BGRA 缓冲；
     - **有界异步写管与失败回退**：主进程经有界写队列（最多 4 帧且不超过 48 MiB）实现下一帧渲染与当前帧写管道流水线重叠；若原始像素路径在任意阶段异常（非用户取消、非 120 秒看门狗中止），自动终止子进程、清理半截临时文件并记录 `fallbackReason`，无缝回退至原有 `image2pipe -vcodec png` 兼容管道重跑；
     - **可开关阶段计时**：通过 `exportWorkToMp4(..., { timingEnabled, onTiming })` 或环境变量 `LINETEST_EXPORT_TIMING=1` 启用，输出准备、帧求值、表面渲染、HTML 合成、离屏挂载、抓帧、像素提取、写管道与收尾各阶段耗时及复用帧统计（默认关闭、零开销，不进入 `scene-runtime` 求值路径）；
   - **WebCodecs 纯画布直通路径（无 FFmpeg 兜底）**：当未找到 FFmpeg 且 `preferFastCanvasEncode !== false`、当前帧为单一全画幅不透明 `canvas2d`/`three` 自定义画面（无字幕、叠加层、特效或转场叠层）时，离屏 WebCodecs 导出直接消费 `SurfaceHost.withRenderedFrame` 画布生成 `VideoFrame` 编码（跳过每帧 `capturePage()` PNG 往返）；一旦存在透明通道或 DOM/SVG 叠加，自动按帧无缝回退原有截图合成路径；
   - 外部视频图层在导出时跳过代理，由后台受控纯 LGPL `ffmpeg`（支持通过 `~/.linetest/config.json` 的 `ffmpegPath` 显式配置并经许可证校验）或离屏解码提取原始高清源帧送入同一合成器；
   - 开启 `normalizeLoudness` 时目标响度默认 `-16 LUFS`（FFmpeg 路径使用标准 EBU R128 `loudnorm`；WebCodecs 离线混音使用分块 RMS 近似积分响度并限幅至 `-1.5 dBFS`）；导出任务在 `JobQueue` 中采用 120 秒无进展看门狗，逐帧推进自动重置计时，准备、音频解码/混音、FFmpeg `loudnorm`/`+faststart` 收尾（含 `-progress pipe:1` 子进程输出）与离屏 WebCodecs 封装阶段定期发送心跳保活，仅在连续 120 秒既无进度也无心跳时以「导出 120 秒无进展」中止。
   - 视频代理模块 `proxy-manager.ts` 在合规纯 LGPL FFmpeg 可用时生成 `.linetest/proxies/` 720p 短 GOP 代理与源帧映射索引，预览已直接消费（见上文第 2 条）。
4. **随包 FFmpeg（纯 LGPL）**
   - `scripts/build-ffmpeg-lgpl.sh`（`pnpm build:ffmpeg`）下载固定版本源码，校验 sha256 与 GPG 签名后以 `--disable-gpl --disable-nonfree --disable-version3 --disable-autodetect` 静态编译 `ffmpeg` / `ffprobe`。只启用 `file` / `pipe` / `fd` 协议（FFmpeg 9 把 `-i -` 映射为 `fd:`，导出经 stdin 送帧依赖它）、`lavfi`、VideoToolbox / AudioToolbox、zlib 与静态链接的 dav1d 1.5.5（BSD-2-Clause，AV1 解码，`scripts/build-ffmpeg-lgpl-dav1d.sh` 固定源码 SHA-256，构建需 Meson、Ninja、pkg-config），最低 macOS 13.0。产物写入 `apps/desktop/vendor/ffmpeg/<platform>-<arch>/`（不入库），含许可证与构建信息，构建末尾自检许可证与 stdin 管道编码。
   - `electron-builder.yml` 的 `extraResources` 把产物放进 `Resources/ffmpeg`；`pack:mac:*` 先跑 `scripts/verify-ffmpeg-bundle.mjs`，缺失或不合规即中止打包。正式签名公证时随包二进制同样需要 hardened runtime 签名。
   - Windows x64：`scripts/build-ffmpeg-lgpl-win.sh` 在 Linux 上用 `mingw-w64` 交叉编译同一份已校验源码（与 macOS 共用 `scripts/ffmpeg-source-common.sh`），使用 Windows 原生线程、静态 MinGW 运行时与静态 zlib，启用 Media Foundation（`h264_mf`），产物写入 `vendor/ffmpeg/win32-x64/`；`verify-ffmpeg-bundle.mjs` 以纯 JS 解析 PE 导入表（含延迟导入），只允许 Windows 系统 DLL。`electron-builder.yml` 按平台拆分 `mac.extraResources` / `win.extraResources`，`pack:win` 产出未签名的 `Linetest-<version>-win-x64.exe`（NSIS，可选安装目录）与 `.zip`。导出在 Windows 上先试编码一帧 `h264_mf`（按画幅 6/10/24 Mbps），失败回退 `mpeg4`。CI 打包与发布流程见 `docs/RELEASING.md`。
   - 查找顺序：设置 `ffmpegPath` → `LINETEST_FFMPEG_PATH` → 随包 → `PATH` → 登录 shell `PATH`。随包二进制许可证校验不合规时直接报错，不静默回退。`ffprobe` 优先取与已选 `ffmpeg` 同目录的，其次随包，最后 `PATH`。

### 3.1 原理模板库（参数化教学动画底座）

为解决通用视觉原语表现力有限、而导演从零手写 Canvas 2D 动画成本过高的问题，系统在 `SCENE_TEMPLATE_CATALOG` 基础上引入**原理模板库**，通过结构化 JSON 参数直接生成帧确定性的教学动画：

- **目录分组（`category: 'stage' | 'principle'`）**：`packages/contracts/src/ipc.ts` 的 `SCENE_TEMPLATE_CATALOG` 为每条模板声明分组，现有 7 套片头/舞台模板标记为 `stage`，参数化教学模板标记为 `principle`（现有 6 套：`principle_token_stream` Token 序列流水线、`principle_formula_stage` 公式推演舞台、`principle_matrix_grid` 矩阵与掩码网格、`principle_distribution_compare` 分布对比与正残差归一化、`principle_param_sweep` 参数扫描曲线、`principle_timeline_bars` 时间线与同比例尺甘特对比），左侧元素库自动按分组呈现「原理模板」与「3D 与动效舞台」。
- **严格参数校验注册表（`packages/contracts/src/principle-templates.ts`）**：每个原理模板在 `PRINCIPLE_TEMPLATE_PROP_SCHEMAS` 中登记独立的 `z.strictObject` 参数 Schema（附带中文 `describe` 与字段级错误文案），同时在 `PRINCIPLE_TEMPLATE_STAGED_SCHEMAS` 自动派生通用多状态 `stages` Schema（最多 8 个阶段，按 `at` 秒严格递增，每个阶段复用同一单阶段严格 Schema 并输出带阶段序号的中文字段报错）。`propose_scene_template` 与 `propose_storyboard_draft` 在目标模板属于 `principle` 时强制执行 `validatePrincipleTemplateProps`，缺字段、类型不符、越界、非单调节拍或非严格递增阶段均返回字段级中文报错供 AI 导演即时修正；`stage` 舞台模板的原有浅合并校验行为保持不变。
- **共用节拍时间轴与多阶段推进（`beats` / `stages` 约定）**：所有原理模板均接受可选 `beats: number[]`（单位秒，相对当前片段起点，单调不减），定义每一步视觉揭示时刻。若已存在旁白词级时间戳，导演按 `(word.startTick - clip.range.startTick) / 60000` 换算为节拍秒数；缺省或长度不足时由 `resolvePrincipleBeats` 按片段总时长均分补齐。严格保证 `timeSec < beats[i]` 时第 `i` 步未揭示、`timeSec > beats[i]` 时平滑揭示。多状态长镜头支持传入 `props: { stages: [{ at, props }, ...] }`，底座统一按 `timeSec` 确定性选取当前唯一可见阶段、以该阶段起点为零点驱动其 `beats`，并在相邻阶段间执行固定 0.3 秒先淡出旧阶段再淡入新阶段的确定性 dip 过渡（背景底板保持不动不闪黑，`measureElements` 仅上报当前可见阶段内容框，各模板主体源码零侵入）。
- **共享 Canvas 2D 绘图工具集、字幕净空推导与内容框上报（`apps/desktop/src/main/principle-templates.ts`）**：所有原理模板源码统一前置拼接 `PRINCIPLE_SHARED_PRELUDE` 并经底座包装导出 `renderFrame` 与 `measureElements`，内置：
  1. 自动缩字与多行折行文本（`fitSize` / `text` / `wrappedText`）、紧致上下标公式渲染（`__pParseMath` / `__pDrawMath`，供 `principle_formula_stage` 与 `principle_param_sweep` 侧栏公式块共用）、圆角盒与高亮光环描边（`box` / `highlightStroke`）、芯片（`chip`）、连线与箭头（`line` / `dot` / `arrow`）；
  2. 确定性缓动 `ramp`、节拍求值 `__pBeatProgress` 与多阶段调度 `__pRenderWithStages`（零随机数、零挂钟时间，仅消费 `ctx.timeSec` / `ctx.progress`）；
  3. 主题色派生 `__pDeriveTheme`：基于作品 `theme.background` / `foreground` / `accent` 自动判别明暗底并派生高对比度面板色、边线色、通过绿（`positive`）、拒绝红（`negative`）、警示黄（`warning`）与信息蓝（`info`），与工作台界面主题严格隔离；
  4. 横竖屏安全网格 `__pLayout` 与 `measureElements` 上报：底部字幕净空由 `@linetest/scene-runtime` 导出的 `computeSubtitleOccupiedBounds`（基于 `safeArea` 与 `paginateSubtitle` 最多 2 行、全字幕样式最坏占用）加 24px@1080p 呼吸间距动态推导，竖屏同时遵守 `safeArea(9:16)` 平台左右与顶部预留区；`evalFrame` 同步调用自定义画面可选导出的纯函数 `measureElements(ctx)`（原理模板底座同时上报全画幅 `opaqueBackdrop: true` 遮蔽底板与真实前景内容框），使 `inspectFrameLayout` 既跳过全幅容器底板误报、对被上层完全不透明底板（`opacity >= 1`、`blendMode === 'normal'`）完全覆盖的下层前景免报重叠与安全区误报（部分遮蔽、半透明/混合叠加与永远置顶的字幕仍照常检查），又能基于真实内容框检出越界与字幕重叠；主进程在竖屏自动重排后经 `portrait-layout-audit.ts` 复用 `scene-runtime` 采样 9:16 代表帧并将帧级遮挡/溢出/字号告警合并进工作台快照 `portraitWarnings`（`core` 仍保持零 `scene-runtime` 依赖）。
- **模板文件组织**：每个模板的严格 Schema 放在 `packages/contracts/src/principle-template-<name>.ts`，Canvas 源码主体、默认参数与纯布局函数放在 `apps/desktop/src/main/principle-template-<name>.ts`，`principle-templates.ts` 只做登记；`PRINCIPLE_TEMPLATE_BUILDERS` 以 `buildCode` / `getDefaults` 惰性取值，规避子模块与底座互引时的顶层求值顺序问题。
- **界面复刻运行时（`html`）**：自定义画面第四种运行时，详见 [界面复刻运行时设计](UI-REPLICA.md)。模块 `renderFrame(ctx)` 按时间返回 HTML/CSS、归一化镜头与局部强调，可选 `pointerPath(ctx)` 给出整段光标脚本；`scene-runtime` 以不依赖 DOM 的分词器按白名单重写标记与样式（剥离脚本、事件属性、外部资源、过渡/动画与 `will-change`，返回结构化诊断），样式包进 `@scope`，光标经 CSS 锚点定位对准 `data-lt-id` 元素，镜头二维量化，输出宿主生成的 `<foreignObject>` 进入既有 SVG 合成与截图导出（不走 Canvas 直出）。主进程 `video-tools/html-scene-proposal.ts` 提案时按首尾、中点与点击前后试跑最多 24 帧并去重回传 `diagnostics`，按点击事件表在同一张修改卡附带 `click` 微音效（审阅条件固化目标区间与采用候选，变更后须重新制卡；定稿锁整卡拦截）。
- **模板运行时版本标记与一键刷新**：集中常量 `SCENE_TEMPLATE_RUNTIME_VERSION`（`packages/contracts/src/scene-template-meta.ts`）随底座或任一模板渲染源码变更递增（单测以内容哈希快照强制守护）；物化到 `scenes/*.ts` 的模板源码首行写入 `// @linetest-template <templateId>@<runtimeVersion>`，候选 `CustomSceneSchema` 可选记录 `templateId`（向后兼容旧作品）。`apps/desktop/src/main/template-versioning.ts` 负责版本比对与旧版无标记源码的可靠结构特征识别（不误伤手写 `custom_scene`，无法可靠识别的疑似模板归入 `unidentified`）；`preflight_export`（同步展示于工作台导出弹窗预检列表）与 `inspect_frames` 对落后模板输出「N 个模板可刷新」非阻塞提醒，导演可调 `propose_refresh_scene_templates` 一次性生成单张 `add_take` + `switch_take` 修改卡完成升级。

---

## 四、插件扩展体系与本地 `config.json` 配置

遵循「内置功能即默认插件、落盘终点统一归一」原则，支撑后续平滑接入 AI 视频生成模型、外部素材查询、语音服务与原语扩展包：

### 4.1 四大标准扩展槽位
1. **素材源插件（`MediaSourcePlugin`）**：内置本地文件导入；可扩展无版权图库/视频库查询、图标插图检索、论文/仓库图表提取、个人全局素材库检索。
2. **生成式模型插件（`GenerativeMediaPlugin`）**：可扩展文生视频、图生视频/首尾帧过渡生视频、概念图/背景生成、AI 音效与环境音生成。
3. **语音与字幕插件（`SpeechPlugin`）**：内置试听配音；可扩展本地语音模型、第三方配音接口、词级语音转写对齐。
4. **视觉原语包插件（`ScenePackPlugin`）**：内置核心技术原语；可扩展网络拓扑、算法结构、3D 硬件示意或外部公式渲染桥接包。

### 4.2 工作流闭环机制
- **工具自动挂载**：插件向主进程 `PluginHost` 注册后，其工具定义自动汇入 `session/new` 的内置 `stdio` 工具桥，右侧 ACP 智能体即刻可用。
- **内联交互与异步队列（`JobQueue`）**：查询类插件返回**素材挑选网格卡**；耗费算力或接口额度的生成式插件默认弹出**生成参数确认卡**，确认后进入主进程异步 `JobQueue` 后台运行并流式推送进度，不阻塞剪辑。`JobQueue` 支持按任务声明两种超时策略：总时长上限 `{ kind: 'total', ms }`（默认 120 秒）与无进展看门狗 `{ kind: 'stall', ms }`（每次 `progress()` 或 `heartbeat()` 重置计时器；超时以 `TimeoutError` 记为 `failed`，主动取消记为 `cancelled`，两者严格区分）：
  - **导出（`export`：`start_export` / `export_video`）**：`{ kind: 'stall', ms: 120_000 }`。逐帧渲染按帧刷新进度，不推进帧进度的准备、音频混音、FFmpeg `loudnorm`/`+faststart` 封装与离屏 WebCodecs 收尾阶段定期发送心跳；连续 120 秒既无进度也无心跳时终止子进程并报错「导出 120 秒无进展」。
  - **旁白配音（`batch_synthesize_narration` / `synthesize_narration`）**：单句超时 120 秒 + 队列无进展看门狗 `{ kind: 'stall', ms: 135_000 }`（每完成一句推进进度，长片段内按自然句发送心跳）。取消或超时沿 `AbortSignal` 传至 HTTP / `say` / MCP 驱动（MCP 发送 `notifications/cancelled`）并阻止后续写 `.linetest/tts-cache/`；批量配音中途单句超时或失败时立即停止后续句子，已完成部分照常生成修改卡，并返回 `failedClips`、`remainingClipIds` 与「已完成 N 句，失败 M 句：原因…」摘要供续配。
  - **外部媒体生成（`add_media` 的 `source: generate`）**：`{ kind: 'total', ms: 600_000 }`（10 分钟总时长上限，适配无增量进度回调的外部排队生图/生视频服务）。
  - **抽帧与短预览检查（`inspect_frames` / `inspect_storyboard` / `render_preview_clip`）及其他默认任务**：保持默认 `{ kind: 'total', ms: 120_000 }`。
- **批量导入与拖入**：素材抽屉「导入素材」走多选系统文件框；从访达拖入时由 `preload` 经 `webUtils.getPathForFile` 取得系统交付的本地路径（脚本构造的 `File` 没有路径），以 `import_asset.filePaths` 一次提交，主进程逐个按与按钮相同的格式校验与登记，只入素材库，跳过的数量写入快照 `importNotice`（不含文件名与目录）。
- **授权判定**：`contracts` 的 `isHostAsset` 按登记来源与宿主归档规则识别配音、底乐、音效、口播录音、抽取原声与录屏产物，这些素材不参与授权提醒；`assetLicenseWarnings` 把未标注与受限素材分别合并为一条预检提醒，只带文件名（`fileNames` 禁止目录）。旧作品在计算时判定，不改写清单。
- **成片发布**：导出文件默认 `<标题>.mp4` / `<标题>（竖屏）.mp4`，重名递增 `(2)`，独占创建不覆盖，成片按系统 umask 用普通权限；`defaultExportPreset.normalizeLoudness` 缺省为 `true`，用户在导出框取消后经 `set_export_loudness` 记住。
- **语音识别设置与切句**：「设置 → 语音识别」一次提交识别方式与云端参数（`save_speech_recognition.cloud`，凭据仍只存 `plugins.openai_speech` 并沿用按协议、主机、端口的绑定规则）；云端「测试连接」由主进程以已保存凭据 `GET {baseUrl}/models`（10 秒超时、拒绝重定向、丢弃响应正文）。选定的识别方式对素材转写和语音指令都生效，不跨驱动回退。云端识别同时请求词级与句段级时间戳，`asr-protocol.ts` 按句段归组并把超过约 12 秒或 40 个汉字的句子在最长停顿处确定性拆分。
- **落盘终点统一归一**：本地导入、检索下载或 AI 生成的媒体文件，落盘后统一经同一个 `AssetIngest` 入口完成**内容指纹登记 → 建帧索引、波形峰值与 720p 代理 → 挂载为目标片段的新候选版本（Take）修改卡**。

### 4.3 本地 `config.json` 全局配置（免系统钥匙串）
- 软件全局偏好（如暗黑/白天界面主题）、已启用插件配置及用户自备的服务接口参数，统一保存在用户全局配置目录的本地可读配置文件 `~/.linetest/config.json` 中（权限 `0600`，采用临时文件 + 原子 `rename` 写入），**不使用系统钥匙串**，彻底避免授权密码弹窗。
- **作品与全局配置物理分离**：`config.json` 不进入任何视频作品目录，分享作品绝不泄露个人配置；同时 ACP 宿主文件接口与 Linetest MCP 工具的路径白名单严格禁止读取作品目录外的 `~/.linetest/config.json`（智能体自带的命令与文件工具由其自身沙箱和权限机制管控，宿主只转达权限请求），外部请求统一由主进程 `PluginHost` 代发。
- 可用 `LINETEST_CONFIG_DIR` 指定独立的 Linetest 配置目录，同时保留本机智能体登录环境。工作台快照只暴露启动通道所需的标识、命令和参数。
- **默认作品库与临时目录保护**：可选字段 `projectsDirectory` 记录默认作品库根目录（缺省回退为 `~/Movies/Linetest`），新建与打开作品/课程的目录选择框均以此为默认位置；设置作品库时拒绝系统临时目录，经目录选择框新建作品或课程选到系统临时目录（含 `realpath` 落入 `os.tmpdir()` 的路径）时会弹出确认提醒，首页也会为临时位置中的最近项目标注「临时位置」。

---

## 五、作品目录架构与核心数据模型

### 5.1 单集视频作品目录结构

每个视频作品对应磁盘上的一个普通开放文件夹，真资产与可重建缓存彻底分离：

```text
<work-folder>/
├── linetest.json             # 作品唯一事实源（画幅、帧率、作品视觉主题、轨道、片段、锚点、定稿锁、素材指纹表）
├── scenes/                   # 已采用的自定义 TS/Web 纯帧画面组件（如 clip_03.take_b.tsx）
│   └── .staging/             # 智能体新写但尚未被「接受」的候选组件暂存区（接受转正，拒绝清理）
├── assets/                   # 随作品归档的自有媒体资产
│   ├── captures/             # 单窗口实拍原片及配套窗口归一化点击记录（cap_01.mp4 + cap_01.events.json）
│   └── generated/            # 插件下载或 AI 生成并被采用入轨的媒体文件（按短指纹命名）
├── snapshots/                # 手动保存的整片命名历史快照（导出记录关联对应快照）
├── exports/                  # 默认成片与字幕导出目录
└── .linetest/                # 本地派生与运行缓存（默认忽略，整个删除后重开作品可 100% 自动重建）
    ├── index.sqlite          # 本地高速索引（出处行号反查、右侧对话与待审修改卡、后台任务队列）
    ├── prepared/             # 固化的画面准备态数据（Shiki 跨步配对表、Dagre 布局坐标快照）
    ├── proxies/              # 720p 短 GOP 预览代理视频、源帧映射索引、预提取的多级音频波形峰值
    └── tts-cache/            # 按 sha256(文本+音色+语速) 命名的单句不可变音频与词级时间戳
```

- **外部大素材按引用登记**：从磁盘其他位置拖入的视频或绑定的代码仓，默认在 `linetest.json` 中记录路径与 SHA-256 内容指纹而不强制复制；需要异地迁移时支持一键归档拷入 `assets/imported/`。

### 5.2 多集课程工作区目录结构（零侵入向上包裹）

```text
<course-folder>/
├── linetest-course.json      # 课程级清单（课节列表、共享风格模板、统一登记的代码仓/数据源路径）
├── shared/                   # 多集共用的片头、图标、字体与可复用镜头模板
├── 01-prefill/               # 标准单集作品目录（含独立的 linetest.json，拆出后仍可单独打开）
├── 02-kv-cache/              # 标准单集作品目录
└── .linetest-course/
    └── index.sqlite          # 跨课节聚合出处索引（源码或数据变更时秒级反查波及哪几集哪几秒）
```

- **单集与课程独立原则**：课程清单 `linetest-course.json` 独立于各课节的 `linetest.json` 之外，拆出任意课节目录仍可作为标准单集独立打开；被动打开课程仅自动校验课程内来源，跨课节外部源码/数据文件扫描须由用户显式触发并严格拦截 `~/.linetest/config.json` 及其真实软链接目标；单节清单损坏时按缺失降级展示，不阻断其余健康课节索引与保存；课程风格同步前严格检查定稿锁，拒绝静默覆盖含已定稿片段的课节。
- **默认行为契约**：静音自动阅读排时默认 `220` 字/分钟；影院字幕（`cinema`）行内 `**关键词**` 与 `highlights` 高亮缺省沿用成片 `accent` 色；双语 `secondaryText` 原地编辑保留原录音与词锚；自录音频导入（`media`）与已配音旁白均可经 `propose_narration`（`mode: align`）产出待审修改卡（转写与去静音分卡审阅）；第三方插件搜索回显及 `speechProfiles`（含本地 `mcp_speech` 启动参数）与未迁移遗留字段进入快照或日志前统一脱敏。

### 5.3 有理数整数时间刻度与语义锚点求值

1. **整数 Tick 时间系统**：底层统一采用 **`1 秒 = 60,000 Ticks`** 整数时间；针对 `24000/1001` 等非整帧率，按绝对帧号以有理数换算 Tick 边界，彻底消除浮点累积误差。
2. **语义锚点拓扑展开**：叠加层、字幕、原语动作与特效支持挂靠在具名节点或某句台词的具体词锚点上（`{ targetClipId, cueId, offsetTicks }`），由 `packages/core` 的 `resolveTimeline` 实时展开为当前快照的绝对帧区间。

### 5.4 修改卡（Modification Card）的内存投影与生命周期模型

- 每张修改卡由**按语义 ID 寻址的结构化领域命令（`Command[]`）+ 可调参数表（`tunableParams`）**构成，统一以 `#<cardId 前 8 位>` 短 ID 在审阅界面与导演回执中对齐。
- **零污染实时试看**：审阅或拖动卡内滑块时，主状态 `baseWork` 不变，`packages/core` 瞬时计算内存投影 `previewWork = applyCard(baseWork, draftCard)` 驱动预览窗。
- **多卡独立与定稿锁联动**：按片段/元素语义 ID 寻址使不同镜头的修改卡可按任意顺序独立接受或拒绝；审卡中途手动锁定某片段时，触碰该片段的待审卡立即自动标红拦截。
- **取代与撤回终态（仅失效、绝不自动生效）**：修改卡状态涵盖 `pending`、`blocked_by_lock`、`accepted`、`rejected`、`superseded`（记录 `supersededByCardId`）与 `withdrawn`（记录 `withdrawnReason`）。所有 `propose_*` 工具均支持可选 `supersedesCardId`，`withdraw_change_card` 支持主动撤回，两者均接受完整 `cardId` 或 8 位短 ID（匹配到多张卡时拒绝），并经宿主强制校验目标卡属于当前作品当前会话且仍处待审态；成功后旧卡在同一 SQLite 事务（取代）或原子更新（撤回）中转为终态、立即移出待审集合、自动退出对该卡的试看并回收其暂存画面/音频文件，绝不触碰正式作品 `linetest.json`。

---

## 六、单窗口素材采集与声音主时钟管线

### 6.1 单窗口纯净采集（只管录成素材，不耦合外部自动化工具）

Linetest 本体不内置受控浏览器，也不重复造网页或终端自动化引擎（右侧 ACP 智能体本身即可调用本机外部工具操作浏览器或终端）：

- **统一采集入口（`native/mac-capture`）**：调用系统级单窗口过滤接口（macOS `ScreenCaptureKit`），只录制指定的单个目标窗口，系统级屏蔽桌面杂物、其他窗口与通知弹窗，同时保障 Linetest 自身的极简拍摄悬浮条绝不入镜。
- **剥离原生光标 + 精确坐标同步**：采集时关闭原生抖动指针捕获（`showsCursor = false`），自研遮挡窗口误点击过滤、窗口移动/跨屏时的内容矩形归一化坐标换算及首帧单调时钟对齐，输出 `mp4 + events.json` 交由 `scene-runtime` 后期非破坏性重绘平滑光标与自动镜头推近。
- **纯矢量命令行展示**：需要可任意改字号、换主题、逐行卡点的命令行画面时，直接将真实命令输出填入内置**终端框视觉原语**按帧矢量渲染。

工作台从顶栏「拍演示」枚举窗口，主进程登记目标、播放头位置和光标、推近选项，调用原生工具激活目标应用。主窗口在拍摄态隐藏，独立悬浮窗经同一预加载桥订阅倒计时、首帧计时和该位置的旁白。两个窗口各自绑定精确入口。重拍回收原片和旁车，再按同一参数开拍。完成后主进程一次性保存片段与素材，释放悬浮窗和临时快捷键，工作台按回执选中片段并定位到起点。普通预览和 A/B 对比按作品、素材 ID 与指纹共用归档录屏的事件旁车，与离屏导出使用同一帧求值器。选中带等待区间的录屏片段后可在时间轴执行裁剪。离屏导出仍缺少录屏视频源帧解码，包含此类片段的 MP4 导出会报告素材帧缺失。

### 6.2 声音主时钟、词级对齐与混音管线

工作台通过只读素材桥按作品、素材 ID 与内容指纹缓存原件。普通监看与 A/B 候选共用沙箱画布，图片直接传入 SVG，视频在工作台按源帧定位并缓存最近解码的 JPEG。时间轴从真实音频提取波形。播放时由 Web Audio 按当前播放头调度旁白、音乐及增益，暂停、静音和跳帧会释放输出节点。

**视频原声随画面候选保存**。只有引用视频的 `media` 画面可以携带 `sourceAudio`。导演通过 `add_media` 入轨或替换、`propose_timeline_edit` 新增片段或候选、`storyboard_draft` 的 `visual: { kind: 'media', assetId, sourceRange? }` 放置视频时，宿主默认保留原声。时间轴提案可显式传 `{ mode: 'on' }` 或 `{ mode: 'off' }`，拒绝导演填写原声的 `assetId`。开关变更随候选切换一起审阅并遵守定稿锁。口播精剪、Vlog 蒙太奇和录屏继续使用各自的声音策略。旧清单不迁移，缺省静音。

宿主复用口播的 `extractVideoVoice` 以 `first_pts=0` 抽取 48 kHz WAV，按原片指纹复用，待审卡独立持有暂存文件。试看时仅投影素材登记，接受时按 WAV 指纹去重归档并将 `{ mode: 'on', assetId }` 绑定到视频候选。撤回、拒绝和取代时回收该卡暂存。无音轨或抽取失败时仍可审阅画面，回执通过 `originalAudioWarnings` 指明素材和原因。大纲和片段详情的 `originalAudio` 分别以 `on`、`off`、`none` 表示可播放、明确关闭或播放方式不支持、无音轨或未绑定。

预览和两种导出共用 `audioIntervals`。正向原速按画面 `sourceRange` 取段，隐式窗口裁切后使用 `implicitPlaybackOrigin.offsetTicks`，移动和拆分沿用画面时钟。变速、倒放、定格及循环静音，避免视频周期和 WAV 实际样本数不同导致逐圈错位。带可播放原声的画面轨参与静音、独奏和轨道增益，片段增益与淡变照常生效，原声按人声触发配乐闪避。时间轴 M/S 仅供试听，成片混音通过修改卡调整。

素材抽屉和顶栏从播放头导入，已登记素材可再次插入。脚本抽屉支持单句配音、补齐全部未配音台词、改词和导出字幕。创作者的 `edit_take` 保留仍匹配的词锚并移除旧录音，重配后更新时长和词表。字幕默认写入作品目录。

每条旁白片段底层统一维护词级时间表 `words[{ text, startTick, endTick }]`：
- **统一多云与本地 MCP 配音路径**：所有配音统一收口至 `speechProfiles` 唯一入口（插件层仅保留 OpenAI 兼容 ASR 词级对齐，不再注册或调用独立 `mcp_speech` 配音插件）；启动读取 `config.json` 时由 `speech-config-migration.ts` 将旧 `plugins.mcp_speech` 幂等迁移为 `driver: 'mcp_speech'` 配置档（已有等价档则复用；旧配置为原生效源时自动设为默认档），成功后经临时文件 + 原子 `rename` 写回并移除旧字段以防凭据双存，失败或坏数据时原样保留旧字段并经快照 `speechMigrationWarning` 提示用户。主进程通过 `speech-gateway.ts` 统一适配 11 种云端、本机（含宿主级长驻 `McpSpeechClient` 进程池复用）与自定义 HTTP 语音驱动，全部在网关出口重建干净的 44 字节标准 16-bit PCM WAV（阻断尾块夹带），并在配置摘要中仅公开 URL 来源、严禁凭据（含 `mcp_speech` 启动参数敏感标志）进入渲染进程或作品目录。展示字幕保留 `**关键词**` 高亮标记，朗读文本按作品 `pronunciationDict` 预处理后按句切分并缓存在 `.linetest/tts-cache/`；重配支持 `ripple`（默认双向排时：变长顺延、变短前移收拢多出空白并均保留原有句间停顿）与 `compress_gaps`（压缩句间空白、变短时不前移以维持总长）排时策略及保留上一版候选，ACP `synthesize_narration` 经非破坏性 `add_take` + `switch_take` 修改卡提交，不覆盖后续人工编辑。
- **配音站点与失败回执**：MiniMax 新档默认写入 `site: 'cn'`，旧档未指定时按 `global` 处理。非空 `baseUrl` 优先，两端都未手填地址时才允许 MiniMax 在官方站点间保留密钥，切入、切出或修改自定义地址仍校验端点与凭据。网关只用 HTTP 状态、已知业务码和宿主异常归类，原 `workbench:preview-speech-profile` 通道返回 WAV 或固定的 `{ reason }`，播放失败由工作台判断。单句与批量配音向导演返回宿主文案和「设置 → 配音」入口，不附带服务商原文、地址或底层异常。
- **自录口播路径**：字幕面板内置麦克风采集（16-bit PCM WAV 编码，抽屉收起自动释放硬件，单次录音限制 48 MiB），经 `save_recorded_voice` 重建标准 WAV 归档并防同轨重叠入轨；若配置了 ASR 语音插件则自动经 宿主内部对齐（`save_recorded_voice` 的 `autoAlign`） 产出词级转写与去长静音待审修改卡。
- **全链路混音一致性**：Web Audio 实时预览、LGPL FFmpeg 导出与 WebCodecs 离屏导出共用同一套轨道静音/独奏/增益、片段连续增益与淡入淡出、循环相位（`loopOffsetTicks` 在拆分/左裁时持续累计）、单声道原幅立体声上混（`center_mix_level=1.0`）及可配置旁白闪避（`effectiveDuckGainDb`）语义；内置 4 款 16 秒确定性立体声无缝循环底乐预设，支持试听只读桥与一键循环铺满至片尾。

---

## 七、技术选型、自研核心与开源协议边界

### 7.1 全栈基础与工程工具链

| 层级 | 选定方案 | 说明 |
|---|---|---|
| **运行时与包管理** | Node 24 LTS + `pnpm@10` Workspace + TypeScript 5.9 (`strict`) | 与 Electron 内置 Node 对齐，免原生编译直接使用 `node:sqlite` |
| **桌面外壳与构建** | Electron 45+ + `electron-vite` + `electron-builder` | 主进程、工具桥、Preload、主界面与离屏窗口统一构建 |
| **界面、主题与图标** | React 19 + `react-router`（`MemoryRouter`）+ CSS Modules + 语义化双主题 CSS 变量（`dark` 暗黑科技风 / `light` 白天明亮风）+ Hugeicons 图标库 | 内存路由不改动主帧文件 URL；界面主题与视频成片主题严格隔离 |
| **质量门禁** | `vitest` + `eslint` (`typescript-eslint`) + `prettier` + `scripts/check-boundaries.ts` | 统一通过 `pnpm check:local` 纯本地一键执行；`vitest.config.ts` 默认把 `LINETEST_CONFIG_DIR` 指向临时目录兜底隔离真实配置；真 FFmpeg 导出测试需设置 `LINETEST_TEST_AUDIO_FFMPEG=<ffmpeg 路径>` 才运行 |

### 7.2 直接复用的成熟开源库（商业友好协议）

| 子领域 | 采用方案 | 协议 | 职责与集成防坑规范 |
|---|---|---|---|
| **ACP 与工具桥** | `@agentclientprotocol/sdk` + `@modelcontextprotocol/server` (v2) + `zod` + `shell-path` | Apache-2.0 / MIT | 标准 ACP 宿主、内置 `stdio` 工具桥参数校验与 JSON Schema 转换、异步补齐 macOS `PATH` |
| **内置导演** | `@earendil-works/pi-coding-agent`（精确版本）+ `pi-acp` | MIT | 随包智能体运行时；私有配置目录、关闭遥测与联网命令、不启用订阅登录，详见第八章 |
| **桌面端内存路由** | `react-router` | MIT | 仅使用 `MemoryRouter` 管理欢迎页、工作台与设置分区，绝不触碰主帧 `file://` URL，保持 IPC 来源鉴权不变 |
| **预览画布控制框** | `react-moveable` | MIT | 图层拖拽、八向缩放、旋转控制柄与对齐吸附线；松手一次性提交结构化 Command |
| **时间轴手势** | `@use-gesture/react`（轨道变多时按需加 `@tanstack/react-virtual`） | MIT | 负责拖拽生命周期与取消边界，多轨语义时间轴视图自研 |
| **代码块平滑演进** | `shiki` + `@shikijs/magic-move/core` | MIT | 仅在准备阶段调用 `/core` 生成跨步 Token 配对表并固化保存（规避默认挂钟超时差异），按帧位移由 `scene-runtime` 求值 |
| **架构图与流程布局** | `@dagrejs/dagre`（正交绕障可选 `@msagl/core`） | MIT | 准备阶段计算节点坐标与连线路由快照，交由自有 SVG 原语按帧绘制 |
| **弹簧、缓动与形变** | `popmotion` (`spring`) + `d3-ease` + `flubber` | MIT / BSD-3 | 使用 `spring(opts).next(tMs)` 随机跳帧采样，严禁调用自动播放 `animate()` |
| **公式与手绘圈注** | `katex` + `roughjs` + `perfect-freehand` | MIT | 公式离线渲染；`roughjs` 传固定非零 `seed` 并禁用调用 `Math.random()` 的 `dots` 填充 |
| **音频波形峰值** | `@waveform-playlist/webaudio-peaks`（单句试听可选 `wavesurfer.js`） | MIT / BSD-3 | 素材入库时提取多级缩放 `min/max` 峰值缓存 |
| **解码、代理与导出** | 随包纯 LGPL 构建 `ffmpeg / ffprobe` + `mediabunny` | LGPL-2.1 / MPL-2.0 | 预览经 `<video>` 流式读取 720p 代理取帧；`mediabunny` + WebCodecs 负责离屏导出编码与 MP4 封装；纯 LGPL `ffmpeg` 生成代理并调系统硬件编码器完成导出与混音 |

### 7.3 明确排除项（许可证红线）

- **排除 Remotion**：商业许可证禁止包装为派生视频软件售卖，且存在按次渲染计费条款。
- **排除 GSAP**：自定义许可证对可视化动画编辑工具有额外授权限制。
- **排除启用 `--enable-gpl` / `--enable-nonfree` 的 FFmpeg 构建**：严防 GPL 传染与不可再分发条款。
- **排除 `elkjs`（含 GPL-3.0 选项）与 `waveform-data`（LGPL-3.0）**：统一由上述 MIT 方案替代。

---

## 八、内置导演

让没有安装任何编程智能体的用户装上就能用导演：桌面端随包内置基于开源 Pi（MIT）的导演，使用用户自己填写的模型厂商 Key。它与第一章的本机智能体走同一套 ACP 宿主、工具桥、修改卡与安全围栏。产品要求见 [产品文档](PRODUCT-SPEC.md) FR-18。

### 8.1 通信拓扑

```text
[ 渲染进程 · 智能体侧栏 / 设置「内置导演」 ]
        │  ▲  Electron IPC（窄桥按需读取离线模型目录；快照只含公开配置与看图能力，从不出现 Key 明文）
        ▼  │
[ Electron 主进程 · AcpHostManager ]
   └── stdio ──▶ 内置导演（随包 Pi + pi-acp，ELECTRON_RUN_AS_NODE）
                    └── HTTPS ──▶ 用户所选模型厂商（随包 Pi 原生厂商实现或自定义 OpenAI 兼容接口）
```

### 8.2 随包 Pi

- **依赖、目录快照与打包**：`apps/desktop` 以精确版本固定依赖 `@earendil-works/pi-coding-agent@1.9.0`（MIT，版权 Earendil Inc.）。`scripts/bundle-builtin-agent.mjs` 在构建时把 Pi 的生产依赖树（保留动态模块、Worker 与 WASM）、连接探测入口 `connection-probe.mjs`，以及由 `scripts/builtin-provider-catalog.mjs` 从随包 `@earendil-works/pi-ai` 离线生成的厂商与模型目录快照 `provider-catalog.json`（当前 34 家单 Key 厂商、1,280 个模型，其中 978 个支持看图）输出到 `out/builtin-agent/`，随 `extraResources` 打入 `Resources/builtin-agent/`，经 `ELECTRON_RUN_AS_NODE=1` 用 Electron 自带运行时启动，不要求用户安装 Node 或 Pi；macOS arm64 安装包总增量约 146 MiB（目录快照约 0.17 MiB）。主进程不加载 `pi-ai`，仅在设置页打开时通过只读 IPC `workbench:builtin-provider-catalog` 读取快照；快照缺失或损坏时诊断为 `missing_bundle`。升级 Pi 版本属于依赖变更，需单独评估。
- **许可证闸门**：打包脚本逐包核对生产依赖（当前 122 项，均为 MIT / Apache-2.0 / BSD-3-Clause / ISC / 0BSD / BlueOak-1.0.0），出现 GPL 选项或声明即中止构建。唯一的双许可例外是 `quickjs-wasi@3.6.2` 内嵌的 Mbed TLS 4.0.0（上游 Apache-2.0 OR GPL-2.0-or-later），本发行版选用 Apache-2.0，白名单绑定组件、版本、许可表达式与二进制 SHA-256。全部许可文本汇总为随包 `THIRD_PARTY_NOTICES.txt`，设置页可直接定位。
- **接入方式与禁落盘会话**：沿用现有 Pi 通道的 `pi-acp` 适配与工具注入（第 1.3 节：独占临时目录、`.pi/mcp.json`、关闭内置文件工具与扩展发现），经 `PI_ACP_PI_COMMAND` 指向随包 Pi 入口；内置通道只从随包位置解析，绝不在 PATH 上查找同名程序。同时传入 `--no-session`、`--no-skills`、`--no-context-files`、`--no-prompt-templates`（因宿主已对 Pi 禁用 `loadSession`，关闭会话落盘可避免含 base64 截图的 JSONL 在本地无限堆积），并加载宿主随包的 `protect-history` 扩展，在完成消息进入后续对话前清除厂商回显的 Key。对渲染进程与修改卡流程完全透明。
- **私有配置目录与最小环境**：通过 `PI_CODING_AGENT_DIR` 指向 `<configDir>/agents/builtin/`，宿主在每次启动前原子生成 `settings.json`（`defaultProvider`、`defaultModel`、`enabledModels`）。选择随包目录中的原生厂商时，不写 `models.json`（并清理旧的自定义 `models.json`），仅通过该厂商在目录中记录的单个环境变量名注入 Key（通过 `LINETEST_BUILTIN_KEY_ENV` 告知脱敏扩展，其余厂商环境变量绝不出现）；选择 `openai_compatible` 时生成 `models.json` 并按用户勾选写入 `input`（默认仅 `['text']`），Key 经 `LINETEST_BUILTIN_MODEL_KEY` 注入。宿主从不写入 `auth.json`；Pi 握手时会自行创建内容为 `{}` 的 `auth.json`（`0600`），回归测试保证它始终为空或不存在、私有目录内所有文件不含 Key 且无 `.jsonl` 会话文件。`HOME` / `USERPROFILE` 指向私有目录下的 `home/`。子进程仅继承操作系统启动必需变量以及企业代理 / 自定义 CA 变量（`HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY`、`NO_PROXY` 及其小写、`NODE_EXTRA_CA_CERTS`、`SSL_CERT_FILE`、`SSL_CERT_DIR`），不继承用户 shell 中的凭据、`NODE_OPTIONS`、`PI_*` 与全局 `~/.pi` / 全局 MCP 配置。
- **对外联网只走模型请求**：启动环境固定设置 `PI_OFFLINE=1` 与 `PI_SKIP_VERSION_CHECK=1`（Pi 1.9.0 通过离线模式关闭联网模型目录刷新与版本检查），`settings.json` 关闭统计。宿主只放行 6 个本地斜杠命令（`compact`、`autocompact`、`session`、`steering`、`follow-up`、`name`），其余一律拒绝，`/login`、`/share`、`/bug`、`/update`、`/changelog` 等联网或依赖 `PATH` 的命令均不可用；ACP 会话配置仅透出当前已配置厂商的模型与思考深度（侧栏可直接切换同厂商模型并同步回配置，绝不跨厂商或切到订阅模型）。端到端测试以子进程 TCP 探针确认整个会话只连接所配置的模型地址。
- **严格禁止订阅登录与多凭据云网关**：构建期目录策略显式排除 `openai-codex`、`google-ai-ultra`、`github-copilot`、`radius`、需要多凭据字段的云网关（`amazon-bedrock`、`azure`、`google-vertex`、`cloudflare-workers-ai`、`cloudflare-ai-gateway`）及无对话模型的 `typesafe`。同时支持 API Key 与 OAuth 的厂商仅走单 Key（Anthropic 强制只用 `ANTHROPIC_API_KEY`）；宿主在保存和启动/探测阶段拦截非 `sk-` 前缀的 OpenAI 令牌与 Anthropic `sk-ant-oat` 订阅令牌，防止 Pi 按订阅协议发请求。
- **命名与署名**：界面通道与设置卡片统一称“Linetest”（与 Codex / Claude 等本机通道并列），不在设置页底部展示内部运行时版本；「关于 / 第三方许可」保留 Pi 及其依赖的许可证全文。

### 8.3 模型厂商配置

- 厂商与模型来自随包离线快照 `provider-catalog.json`（当前 11 家国内厂商、23 家海外厂商，设置页按国内 / 海外分组并提供搜索与常见中文别名，切换厂商默认选中首个支持看图的模型），末尾保留“自定义 OpenAI 兼容接口”（地址须为 HTTPS，本机服务可用 HTTP，不得带凭据、查询串或片段；“支持图片输入”默认关闭，由用户按实际模型勾选）。
- 图片能力按目录与用户声明生效：对不支持图片的模型（实测 `deepseek-v4-pro`），Pi 会将用户附图与 `inspect_frames` 返回的截图自动降级为文字占位，不向纯文本上游发送 `image_url`；设置页同时在模型旁提示“该模型不能查看画面截图，导演的视觉自检会受限”。
- Key 保存在 `config.json` 的 `builtinDirector` 字段，与配音等服务凭据同一套保护规则（`0600`、原子写入）。契约层仅校验结构并在 `AppConfigSchema` 中对单项失效宽容回退为 `undefined`，主进程在加载阶段过滤已下架厂商或模型、在保存与连接阶段按随包目录严格校验，确保历史配置或目录更新绝不导致应用启动崩溃。快照只暴露厂商、模型、可选地址、`supportsImages` 与 `apiKeyConfigured`；Key 与厂商加完整地址绑定，换厂商或地址必须重新输入。
- **连接测试**：原生目录厂商由主进程拉起隔离子进程（`ELECTRON_RUN_AS_NODE=1` + 最小环境 + 独立临时 `HOME` + 20 秒强杀超时）执行随包 `connection-probe.mjs`，调用 Pi 原生厂商实现发送最小探测请求（传入 `maxTokens: 1`；OpenAI Responses 协议强制下限为 16，由 Pi 1.9.0 自动夹紧至 `max_output_tokens: 16`，其他支持 1 的厂商保持 1），错误输出经脱敏；`openai_compatible` 沿用 `GET /models` 且 `redirect: 'error'`。
- 就绪诊断在原有状态之外新增 `missing_bundle`（随包文件或目录快照缺失/损坏）与 `missing_key`（未配置 Key）。用户从未手动选过通道（`agentSelectionExplicit` 未记录）且本机探测完成后没有可用智能体时，默认选中内置导演；已有选择的用户不受影响。
- 首次使用内置导演前，侧栏展示一次说明卡：对话文字与导演查看的抽帧截图会直接发给所选厂商，原始素材、作品文件与配置不会发送，用量由厂商直接计费。确认记为 `builtinDisclosureAccepted`；确认之前不预热、不发送消息。

### 8.4 暂缓：Linetest 云中转、账号与积分

由 Linetest 提供模型中转、手机号账号与按积分计费的方案已写成草案 [云服务接口协议](CLOUD-API.md)，包括本机模型网关（账号令牌不进入智能体进程）与独立云服务仓库的设想。该方案暂缓、未排期；重新启动前需与用户重新确认定价原则与合规前提。
