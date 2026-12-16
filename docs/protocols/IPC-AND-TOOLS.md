# Preload IPC、媒体协议与导演 MCP 工具总览

本文档汇总 Linetest 的三套核心进程边界协议：渲染进程 ↔ 主进程 Preload IPC、只读媒体协议 `linetest-media://`，以及主进程经内置 `stdio` 桥暴露给 AI 导演的 18 个核心 MCP 工具。

> 权威类型与 Zod Schema 唯一定义在 `packages/contracts/src/`；本文档用于快速查表与边界理解。

---

## 一、Preload 安全桥（`window.linetest`）

`apps/desktop/src/preload/index.ts` 在 `contextIsolation: true` 下向渲染进程暴露窄桥 `DesktopBridgeApi`，所有入参与返回值均经过 `@linetest/contracts` 的 Zod Schema 严格校验。

### 1. 状态订阅与命令派发

| 方法 | IPC 通道 | 说明 |
|---|---|---|
| `getSnapshot()` | `workbench:snapshot` | 获取当前完整只读 `WorkbenchSnapshot` |
| `subscribeSnapshot(listener)` | `workbench:changed` | 订阅主进程推送的不可变快照更新，返回注销函数 |
| `dispatch(request)` | `workbench:dispatch` | 派发结构化 `DesktopRequest`（作品生命周期、审阅/定稿/批注、开机自检、本地模型下载/导入/迁移、模板目录刷新/换肤/插入/个人沉淀/`.ltpack` 导入导出、设置保存、对话消息、录音控制等；文件路径一律仅由主进程原生对话框产生） |
| `subscribeLinetestDesktopAction` | `workbench:desktop-action` | 订阅原生菜单/托盘触发的 `open_settings` / `start_capture` |

### 2. 只读媒体、分析与试听查询

| 方法 | IPC 通道 | 说明 |
|---|---|---|
| `readAsset(assetId)` | `workbench:asset` | 读取小体量音频/图片资产二进制 |
| `readAssetUnderstanding(assetId, includeKeyframes?)` | `workbench:asset-understanding` | 读取素材理解详情（镜头、画质、构图、转写、关键帧，不含敏感系统路径） |
| `readVideoProxyIndex(assetId)` | `workbench:video-proxy-index` | 读取 720p 短 GOP 代理的源帧映射索引 |
| `reportProxyDecodeFailure(report)` | `workbench:report-proxy-decode-failure` | 上报渲染层代理视频解码失败，触发主进程哈希校验与自愈或回退原件 |
| `readProjectCover(kind, directory)` | `workbench:project-cover` | 读取首页最近作品/课程封面缩略图 |
| `listCaptureWindows()` / `readCaptureEvents(assetId)` | `workbench:capture-windows` / `workbench:capture-events` | 枚举可录制单窗口及读取归档录屏的点击事件旁车 |
| `readCustomScene(scenePath)` / `readCustomSceneSource(scenePath)` | `workbench:custom-scene` / `workbench:custom-scene-source` | 读取编译后或源码态自定义画面 |
| `readHtmlLayout(request)` | `workbench:custom-scene` | 按布局摘要读取 `html` 运行时离屏元素坐标测量结果 |
| `previewSpeechProfile(profileId, sampleText?)` | `workbench:preview-speech-profile` | 试听已配置配音档（返回 44 字节头标准 WAV 或宿主归类失败原因） |
| `previewAudioPreset(kind, presetId)` | `workbench:preview-audio-preset` | 试听内置底乐（`bgm`）或微音效（`sfx`）预设 |
| `recognizeVoice(input)` | `workbench:recognize-voice` | 执行“对导演说话”录音识别（优先本地 MCP，云端须经显式授权） |
| `intakeComposerFiles(input)` / `savePastedImageAsset(input)` | `workbench:intake-composer-files` / `workbench:save-pasted-image-asset` | 接入对话拖入文件或剪贴板参考图 |
| `preflightExport(aspectRatios?)` | `workbench:preflight-export` | 执行导出前检查（排版、遮挡、模板版本、素材授权与构图告警） |
| `readBuiltinProviderCatalog()` | `workbench:builtin-provider-catalog` | 读取随包离线内置导演厂商与模型目录快照 |
| `fetchBuiltinProviderModels(input)` | `workbench:fetch-builtin-provider-models` | 通过隔离 Worker 拉取指定内置导演账号的可用模型列表（入参/出参经 Zod 校验且密钥脱敏） |
| `getPathForFile(file)` | （同步 `webUtils.getPathForFile`） | 仅从系统拖放的真实 `File` 提取本地路径 |

---

## 二、只读媒体协议（`linetest-media://`）

由 `apps/desktop/src/main/app/` 注册，专供预览窗与离屏窗按 HTTP Range 流式读取本地受控视频与音频：

- `linetest-media://proxy/<assetId>?g=<n>`：读取 720p 短 GOP 预览代理；查询参数 `g` 为递增加载代数，用于绕过 Chromium 媒体缓存。
- `linetest-media://asset/<assetId>?g=<n>`：在代理未就绪或解码失败时按原件物理身份核验后流式回退读取。
- **错误响应约定**：非 `2xx` 响应体固定为空，宿主归类的 ASCII 错误原因放在 `X-Linetest-Media-Error` 响应头（已通过 `Access-Control-Expose-Headers` 暴露）。

---

## 三、导演核心 MCP 工具集（18 个）

主进程经 `apps/desktop/src/acp-bridge/` 在 ACP 会话建立时自动注入 18 个核心视频工具与当前启用的插件扩展工具。所有工具清单总字符数受单测预算约束（`≤ 15,000` 字符），契约唯一定义在 `packages/contracts/src/agent/tools/index.ts`。

### 1. 读取、检索与技能（7 个）

| 工具名 | 核心能力 |
|---|---|
| `get_work_outline` | 返回当前作品结构概况（含当前 `templateContext` 配方/风格标识）、轨道/片段摘要、未处理批注、可选素材/配音/插件清单 |
| `inspect_clip` | 三选一只读查询：按 `clipId/clipIds` 查候选与定稿锁；按 `path` 读 `scenes/` 源码；按 `source` 查出处 |
| `inspect_asset` | 读取素材理解结果（镜头/画质/构图/转写）、对视频按秒抽原片帧或返回静态图；支持 `retryAnalysis` |
| `search_assets` | 跨视听素材归一化台词全文检索 |
| `search_templates` | 渐进检索三层模板目录（画件 `component` / 风格包 `style_kit` / 配方 `blueprint`），个人模板标记 `userPriority: true` 并优先排序 |
| `inspect_template` | 按 `kind + id` 读取单个画件的参数 Schema/默认参数、风格包配色与混音配置，或成片配方的节拍与导演说明 |
| `read_skill` | 空参列目录，`name` 读正文，附 `file` 读参考文件。也可单独传 `items: [{name, file?}]` 一次读取 1–12 项。按请求顺序去重，沿用单项文件白名单。 |

### 2. 画面预览与检查（1 个）

| 工具名 | 核心能力 |
|---|---|
| `preview` | `mode: frames`（按帧抽检与排版/遮挡/构图告警）、`storyboard`（胶片总览与静止/PPT 体检）、`video`（≤ 30 秒小样）；支持 `cardId` 或 `planId` 内存投影试看 |

### 3. 提案与审阅（8 个，均输出修改卡并受定稿锁保护）

| 工具名 | 核心能力 |
|---|---|
| `propose_timeline_edit` | 执行结构化时间轴命令（片段增删移裁拆、轨道、候选、挂靠、位置、特效、转场、主题、混音、词典、变量与精华版） |
| `propose_scene` | `kind: primitive`（内置原语）、`template`（套用内置 43 套及个人/导入画件模板，支持 `anchor` 挂词、`media` 容器槽与透明叠层自动建轨）、`refresh_templates`（一键刷新旧版模板） |
| `propose_custom_scene` | 提交确定性自定义画面代码（`html` / `canvas2d` / `three` / `svg`）至 `scenes/.staging/`，试跑并生成修改卡 |
| `apply_style_kit` | 按指定风格包 ID 一键为整片切换配色、字体、字幕样式、可选转场与人声闪避混音，输出受定稿锁保护的换肤修改卡 |
| `propose_narration` | `mode: text`（改文案/双语/词表）、`align`（本地识别词对齐与去静音）、`synthesize`（单句或批量配音及声画双向伸缩） |
| `propose_auto_edit` | 确定性自动剪辑：`talking_head_cut` / `vlog_montage` / `portrait_reflow` / `silent_pacing` / `trim_capture_idles` / `audio_package` / `storyboard_draft` |
| `add_media` | `source: local`（授权本地库）、`plugin`（外部素材源插件）、`generate`（生成式插件，强制用户确认）；可选同步入轨 |
| `withdraw_change_card` | 主动撤回待审卡（立即置为 `withdrawn`），或对已接受卡生成需用户确认的待审撤销卡 |

> 提案工具均支持 `plan`（归入整片方案卡）与 `supersedesCardId`（原子取代旧待审卡）。

内置导演对当前会话已自动接受的卡有两种纠错。预览误传这类卡号时改看当前正式时间轴，返修同一自定义画面误传这类卡号时按原片段新增候选。两者均在回执说明，待审投影、制卡与定稿锁规则不变。同一片段连续第 3、5 版出现同类硬伤或可见文字溢出时，仅在回执给出建议。

内置导演收到作品总刻度时附全片秒数，批量配音返回区间时附本批区间合计与最晚结束时间，部分重配的终点只代表该批次。时间轴仍使用整数刻度。批量合成不得传单句的 `text` 和 `takeLabel`。底乐区间按刻度左闭右开，内置导演可将相邻且互不包含的至多 0.2 秒重叠对齐到后段起点，回执列出变更。宿主契约仍拒绝重叠。

### 4. 交付与协作请求（2 个）

| 工具名 | 核心能力 |
|---|---|
| `export` | `kind: preflight`（导出前预检）、`subtitles`（SRT/VTT）、`video`（MP4 或 `layer: "overlay"` 透明 ProRes 4444 MOV，支持 `cutId` 精华版）、`cover`（候选时刻或横竖 PNG 封面）、`publish_text`（发布文案与章节） |
| `request_from_user` | 非阻塞向创作者发起需要人工完成的动作卡片（选素材入库、云端识别逐素材同意、录口播入库），完成后自动回执给导演 |

### 5. 内置导演专属联网查证工具（2 个，默认开启且可在设置关闭）

仅在内置导演通道启用联网查证时注入，不暴露给外部本机智能体（外部智能体使用其自带联网能力）：

| 工具名 | 核心能力 |
|---|---|
| `web_search` | 经已启用的 DeepSeek 账号调用官方搜索接口检索公开资料，受全局限流保护并以不可信来源围栏返回 |
| `web_fetch` | 抓取指定公开网页并转为纯文本/Markdown（DeepSeek 官方抓取优先，未配 DeepSeek 时降级至经 DNS 预解析、IP 固定与逐跳重定向校验的 SSRF 硬化本机直抓） |
