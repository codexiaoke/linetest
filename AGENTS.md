# Linetest 仓库开发约定

本文件约束本仓库的人工与 AI 协作修改。产品需求唯一依据见 [产品文档](docs/PRODUCT-SPEC.md)，系统分层与协议见 [技术架构](docs/ARCHITECTURE.md)，编码、主题与注释细则见 [代码规范](docs/CODING-STANDARDS.md)。

## 当前状态

- **第 1 阶段、第 2 阶段主体能力及多云语音/音频混音工作台均已落地并通过本地全量门禁**：
  - 核心五包与桌面端：`packages/contracts`、`packages/core`、`packages/plugin-sdk`、`packages/scene-runtime`、`apps/desktop` 与 `native/mac-capture`（macOS `ScreenCaptureKit` 单窗口采集工具）已交付；
  - 课程工作区（FR-11）：`<course-folder>/linetest-course.json` 零侵入包裹、风格模板继承/提取/同步（尊重定稿锁）、`.linetest-course/index.sqlite` 跨课节出处反查与源变更扫描、顶栏紧凑课程切换弹框与跨集跳帧定位；
  - 画面、字幕与竖屏：影院无底框字幕（`cinema`）与 `**关键词**` 行内高亮、双语副文原地编辑与双语 SRT/VTT 导出、静音自动阅读排时（默认 220 字/分钟）、9:16 竖屏自动重排与 `blur_background` 模糊填边（主进程 `portrait-layout-audit.ts` 同步复用 `scene-runtime` 采样合并帧级遮挡/溢出告警至工作台 `portraitWarnings`）、排版检查 `opaqueBackdrop` 不透明底板遮蔽感知（完全遮蔽下层不误报，部分遮蔽/半透明叠加/字幕重叠照常检出）、内置 `cosmic_scifi` 扩展原语包及 `pack_widget` 扩展槽；
  - 多云语音网关、口播录音与全链路混音：配音配置统一收口至 `speechProfiles` 唯一入口（11 种驱动：OpenAI 兼容、豆包、MiniMax、阿里百炼 CosyVoice、Azure、ElevenLabs 含词时间戳、Fish Audio、Google Cloud TTS、本地 MCP 含长驻进程池复用与结构化表单、macOS `say` 及自定义 HTTP 4 种响应解码），启动读取 `config.json` 时幂等自动迁移旧 `plugins.mcp_speech` 并以临时文件 + 原子 `rename` 写回移除旧字段（坏数据或写盘失败时原样保留并向工作台下发不含凭据的 `speechMigrationWarning`；插件页仅保留指向「配音」的只读说明，配音调用链不再读取插件层）；多配置档凭据隔离（含 MCP 启动参数敏感标志脱敏与更换命令凭据绑定校验）、端点绑定校验、试听只读桥、作品读音词典、`ripple` / `compress_gaps` 旁白排时（`ripple` 双向支持变长顺延与变短前移收拢空白并保留原有句间停顿，`compress_gaps` 变短时不前移以保持总长，均尊重跨轨词锚与定稿锁）、工作台麦克风口播录音（48 MiB 安全上限 + 抽屉收起自动释放 + 可选 ASR 对齐）；4 款 16 秒确定性立体声无缝循环底乐预设、音频抽屉在线试听、连续增益/淡入淡出/循环相位保持、音轨静音 `M`/独奏 `S`/轨道增益以及可调/关闭音乐闪避，Web Audio 预览、LGPL FFmpeg 导出与 WebCodecs 离屏导出三条链路声道电平与包络一致；
  - 内置 ACP 视频导演工作台：33 个内置 MCP 视频工具 + 插件扩展工具（含素材理解只读三件套 `inspect_asset` / `inspect_source_frames` / `search_assets`，以及 `batch_synthesize_narration` 批量配音与 `planVisualSyncToNarration` 声画双向联动对齐（变长延展与变短同步收缩主画、单主画/跨多主画整幕叠加、点状音效及铺满全片水印/底乐裁尾（保留淡出与循环相位，其他局部音频不动），守护 0.5 秒/动画/转场/挂靠节点最小时长安全边界（被满幅不透明原理模板完全遮挡的主画放开动画下限并上报 `occlusionRelaxedMainClipIds`），主画钳位时自动回退后续旁白防止整片错位并上报 `clampedMainClips` 与待重对齐 `beatsNeedRealign`/`beatsNeedRealignDetails`（按片段标题与时间范围点名），定稿锁整组拦截）、`propose_audio_package` 底乐/微音效/闪避一键包装、`propose_scene_template` 7 套舞台模板 + 6 套参数化原理模板（支持主画面轨空位/叠加轨插入与传 `clipId` 原位替换新增模板 take、公共底座、严格 Zod 参数校验、`computeSubtitleOccupiedBounds` 推导的横竖屏 2 行字幕净空与 `measureElements` 真实内容框上报、`beats` 节拍时间轴与多状态 `stages` 0.3s 先淡出再淡入确定性 dip 过渡（背景底板稳定不闪黑）、源码首行 `// @linetest-template <templateId>@<runtimeVersion>` 集中运行时版本标记与 `payload.templateId` 记录，以及 `principle_token_stream` / `principle_formula_stage` / `principle_matrix_grid` / `principle_distribution_compare` / `principle_param_sweep` / `principle_timeline_bars`）、`propose_refresh_scene_templates` 扫描并一键刷新落后运行时版本的模板片段为单张修改卡（兼容旧版无标记源码可靠识别，保留原 `props`/`stages` 与旧 take，跳过锁定/不兼容/无法识别片段，并在 `preflight_export` / `inspect_frames` 与导出预检列表给出「N 个模板可刷新」非阻塞提醒）、`read_custom_scene_source` 无跟随安全读源码、`inspect_frames(cardId)` 待审卡内存投影抽帧、`propose_portrait_reflow`、`propose_silent_pacing`、`propose_trim_capture_idles`，以及全提案工具的 `supersedesCardId` 取代旧卡（含同会话接管被取代卡暂存文件）与 `withdraw_change_card` 主动撤回待审卡）；8 主题渐进导演指南（`editing-guide.ts` + `skills/linetest-video-director/`）；C 端右侧导演面板（可移除成片风格标签、一键直发动态下一步、6 阶段真实工具进度、修改卡 `#xxxxxxxx` 短 ID 标识与多卡「全部接受」）；
  - 素材理解底座与语音识别（FR-14 第一阶段）：定义 [linetest-asr/1 识别协议](docs/ASR-MCP-PROTOCOL.md) 并在设置页新增「语音识别」分区（支持本地 stdio MCP 长驻连接与云端 OpenAI 兼容两种驱动、连接测试、推荐独立参考服务 `codexiaoke/linetest-asr-mcp`，统一接管口播录音 ASR 对齐）；随包 LGPL FFmpeg 后台镜头切分、代表帧抽取、静音与响度统计（不支持编码如 AV1 明确报 `unsupported`）；按作品内容指纹缓存在 `.linetest/analysis/`（与 `WorkMediaSession` 共用原片物理身份核验不整片复制、支持前缀碰撞完整 SHA 目录隔离、打开作品清理 `.building-*` 残留、跳过宿主合成 `tts-*`/`bgm-*`/`sfx-*` 音频、口播录音 `voice-rec-*` 仅统计音频并标 `not_applicable`、云端识别逐素材显式确认后转码校验发送、补转写 `transcribing` 不遮挡已有镜头与转写、拼图缺帧/损坏降级返回文本并后台自愈）；资源抽屉视觉与音频素材共用分析进度角标与只读详情桥（`workbench:asset-understanding`，无路径泄露）、镜头关键帧条、逐句转写、跨视听素材归一化台词搜索（与 `search_assets` 共用 `normalizeTranscriptText`）以及按句带 `sourceRange` 直接入轨（尊重定稿锁）；
  - 预览代理与随包 FFmpeg：预览直接消费 `.linetest/proxies/` 720p 代理与帧索引（代理内容哈希校验、损坏自愈、解码失败上报、原件退避重建、陈旧帧 1 秒上限）；随包自编译纯 LGPL FFmpeg 9.1（macOS arm64 本机 `pnpm build:ffmpeg`；Windows x64 由 `scripts/build-ffmpeg-lgpl-win.sh` 在 Linux 上以 MinGW 交叉编译，启用 Media Foundation `h264_mf`、仅导入 Windows 系统 DLL；打包前 `verify-ffmpeg-bundle.mjs` 按平台强制校验许可证与 Mach-O/PE 依赖）；
  - 导出、插件、桌面生命周期与打包：纯 `canvas2d`/`three` 离屏画布直出 `VideoFrame` 极速导出通道（回退截图路径无缝兼容）、720p 短 GOP 代理生成模块、全片响度归一化（显式开启，默认 -16 LUFS）、自定义纯 LGPL FFmpeg 路径配置、`openai_image_gen` / `pexels_stock_media` / `cosmic_scifi_pack` 插件；「三弧镂空关键帧」品牌 Logo 与全 10 档 Retina macOS Dock/托盘图标、关闭主窗默认常驻顶部菜单栏托盘（录屏计时态、录屏/导出中防误切作品、快速录屏互斥顶栏弹窗）、后台边沿触发原生桌面通知（限量强引用防 GC 回收与文件校验）、GitHub Releases 与自定义 HTTPS Generic/R2 更新检查器（`0.1.0`，未公证阶段显式 `canAutoInstall: false`）、导演技能无跟随安全热加载（`<configDir>/skills/linetest-video-director/`）、设置页「常规与更新」双主题分区，以及 `electron-builder` macOS DMG / ZIP / 目录包与 Windows x64 NSIS / ZIP（`pack:win`，未签名）配置；Windows 导出优先 `h264_mf` 回退 `mpeg4`，更新检查按平台挑选 `.dmg` / `-win-x64.exe`，单窗口录屏与 macOS `say` 在 Windows 上如实降级；GitHub Actions `windows-package.yml`（手动或 `v*` 标签触发）只负责构建 Windows 安装包，发布到 `codexiaoke/linetest-releases` 默认由维护者本机 `scripts/publish-windows-release.mjs` 完成（见 [发布流程](docs/RELEASING.md)）。
  - 内置导演（FR-18）：随包 Pi `@earendil-works/pi-coding-agent@1.9.0` 经 `pi-acp` 作为 `builtin` 通道接入（`Resources/builtin-agent/`，`ELECTRON_RUN_AS_NODE`，构建期 122 项生产依赖许可闸门、`THIRD_PARTY_NOTICES.txt` 与离线厂商目录快照 `provider-catalog.json`），私有 `PI_CODING_AGENT_DIR` / `HOME`、`--no-session` 禁落盘会话与最小子进程环境（仅透传系统必需及代理/自定义 CA 变量），`PI_OFFLINE=1` 关闭联网检查与严格斜杠命令白名单；用户在「设置 → AI 导演」按国内（11 家）/海外（23 家）分组搜索选用随包 Pi 的 34 家单 Key 厂商（1,280 个模型，标注看图/推理/上下文）或自定义 OpenAI 兼容接口（默认纯文本，可勾选支持看图），拦截订阅令牌，原生厂商走隔离子进程最小探测（20 秒超时、OpenAI Responses 遵循 16 token 协议下限），旧配置与下架模型安全回退不阻断启动，首次使用前确认数据发送说明，本机无可用智能体且从未选择通道时默认使用内置导演（DeepSeek `deepseek-flash` / `deepseek-v4-pro` 已完成真实公网连接、对话、工具与截图降级实测）；Linetest 云中转、账号与积分为暂缓草案（`docs/CLOUD-API.md`）。
- **待后续收口**：内置导演其余厂商真实 Key 公网联调及企业代理/私有 CA 环境实测、素材理解后续阶段（文字剪辑/去口误、人脸与构图检测、质量打分、跨作品全局理解缓存、AV1 解码与语音指令）、`list_assets` 外部引用绝对路径收口与长连接单次 MCP 工具调用取消透传、第三方多云 TTS/生成/素材/ASR 插件真机密钥联调、Electron 真机麦克风联调、Windows 安装包真机安装/导出验证、随包 FFmpeg 的 macOS x64 / 通用架构与 Windows arm64 构建、Windows 代码签名，以及 Apple Developer 正式签名与公证（含随包 FFmpeg 的 hardened runtime 签名）。

## 工作准则

- 动工前先检查当前分支与工作区差异，保留已有改动，通读所涉包的公开契约与上述三份文档。
- 每个阶段开工前必须明确范围、交付物与验收方法并取得用户确认；阶段内常规实现与修复不重复请示，涉及架构变更、新增外部依赖或超出范围时先停下说明影响。
- 代码标识符用英文；公共接口、领域不变量、状态转换、帧确定性约束与资源释放必须写中文注释，行为变更时同步更新注释、测试与文档。
- 规范约束新写与修改范围，不擅自删除已有能力；未接通能力如实展示空态或说明，严禁伪造成功返回。

## 不可破坏的边界

- **单向依赖**：`contracts` 零内部依赖；`core`、`plugin-sdk`、`scene-runtime` 仅依赖 `contracts`（`core` 零 DOM/Node FS 依赖，`scene-runtime` 零 Electron 主进程依赖）；跨包仅经声明的 `exports` 访问，禁止相对路径穿透。
- **状态唯一源**：主进程持有作品唯一可变状态与唯一 `node:sqlite` 连接；`renderer` 只消费只读快照并经固定 `preload` 接口发送结构化命令，不另建业务状态机。
- **双主题与画面隔离**：工作台 UI 通过语义 CSS 变量同时支持暗黑科技风（默认 `dark`）与白天明亮风（`light`）切换，严禁硬编码色值；工作台界面主题必须与 `scene-runtime` 视频成片画面主题严格隔离，切换软件外观绝不改变成片像素。
- **时间与帧确定性**：时间轴底层统一使用整数 `60,000 ticks/s` 与有理数帧换算；`scene-runtime` 与自定义画面严格遵循「准备固化 + `evalFrame(frame)` 纯函数抽帧」，严禁随机数、挂钟时间与不受控过渡。
- **ACP 安全与修改卡铁律**：ACP 智能体绝不直接改写 `linetest.json`、解锁定稿或访问作品目录外路径（含 `~/.linetest/config.json`）；一切时间轴与画面改动（含 `scenes/.staging/` 暂存组件）必须经宿主校验后转为修改卡，经用户接受才可生效；敏感文件落盘统一走临时文件加原子 `rename`。
- **许可证红线**：严禁引入 GPL 传染依赖或受限商业库（如 Remotion、GSAP、`elkjs`、启用 GPL 的 FFmpeg）。

## 验证与交付

- 本地验收统一执行 `pnpm check:local`（格式、ESLint、类型、包边界检查与 Vitest），纯本地运行，不配置云端 CI 门禁；GitHub Actions 仅用于 Windows x64 打包（`.github/workflows/windows-package.yml`），不跑测试。
- 测试一律使用临时目录与合成数据，严禁读写用户真实 `~/.linetest/config.json` 或真实作品目录。
- 检查通过后在当前分支创建清晰的本地提交并报告提交号；合并与推送须经授权。汇报严格区分「已实现」「已验证」「未验证」，未跑或失败项如实说明。
