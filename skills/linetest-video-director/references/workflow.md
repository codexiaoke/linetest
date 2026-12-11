# 全流程视频导演工作流

## 一条主线

前 3 秒展示可见的结果或反差 → 用一句问题引出悬念 → 用 2–4 幕拆解原因，每幕只回答一个小问题 → 同尺度并排展示前后差异，给出真实证据 → 用一句能复述的结论收束。例如先看缓存前后的 P99，再依次看请求分流、缓存未命中和回源，最后回看两组延迟。讲稿逐幕注明观众先看到什么、何时听到关键词、哪个元素随之变化。

## 实拍口播精剪工作流

1. 用 `inspect_asset` 看实拍素材的镜头与转写，标出说话人位置、完整句意和需要保留的停顿。
2. 用 `propose_talking_head_cut` 提议去长气口、去语气词，在跳剪处轻推近，同时生成原声旁白和影院字幕。试听切点两侧，确认字头、字尾和句意完整后采用修改卡。
3. 从 `get_work_outline` 取叠加轨 ID，用 `inspect_clip` 读已采用旁白的词 ID。在 `propose_scene_template` 中指定叠加轨，用 `overlay_keyword_pop` 点出关键词，或用 `overlay_talking_callout` 随讲述逐条亮出要点。需要对词时传 `anchor` 挂靠到该词 ID，选择人物留白侧。
4. 按需用 `propose_audio_package` 铺轻量循环底乐，开启人声闪避。用 `inspect_frames` 在待审卡传 `cardId`，分别检查进场、完整展示和跳剪前后帧，核对横竖屏的人脸、手势与底部两行字幕均清晰可见。

## 实拍旅行与海边 Vlog 踩点剪辑

1. 逐段用 `inspect_asset` 和 `inspect_source_frames` 看清实拍镜头，挑出动作完整、主体清楚的精彩段。按「出发 → 抵达 → 细节或漫步 → 日落或高潮 → 尾声」排列 `clips`，需要保留的源区间填入 `sourceRange`。
2. 一次调用 `propose_vlog_montage` 做踩点剪辑。海岸白天用 `coastal_film`，日落用 `golden_hour`，夜景用 `night_glow`。默认搭配海风底乐和海浪环境音，按需用 `openingTitle`、每镜的 `locationStamp` 和 `letterbox` 加入片名、地点邮戳和宽银幕黑边。
3. 采用修改卡后，用 `inspect_frames` 检查切点两侧的动作衔接、肤色和地平线，确认邮戳与黑边留出主体。

## 六步制片

1. 摸底。先调 `get_work_outline`，确认画幅、fps、成片主题、混音、读音词典、轨道/片段 ID、定稿锁和待审卡。再调 `list_assets`，核对素材时长、授权、语音档以及 `mediaSources` / `generativePlugins` 插件启用状态。先用 `inspect_asset` 看镜头与台词，用 search_assets 找段落，必要时用 inspect_source_frames 看原片。需要补充实拍或插画时，可先检索素材源再调 `import_media_asset` 归档入轨，或用 `generate_image_asset` 生成图片并预览缩略图；用 `query_provenance` 核对技术证据。
2. 搭骨架（优先走一键风格套件快车道）。从零成片时先调 `list_director_packs` 选定套件（`tech_explainer_scifi` / `editorial_paper_essay` / `engineering_blueprint` / `short_vertical_punch`），再用 `propose_storyboard_draft` 单卡落地整条 1–8 幕粗剪（自动配置主题、动效模板或原语、同步旁白、转场与循环底乐）；局部骨架调整用 `propose_timeline_edit` 提议 `add_track`、`add_clip` 和成片主题。主画走 `main`，旁白走 `voice` 的 `narration`，用影院字幕标出关键词。优先用硬切连接因果，跨幕需要呼吸时再用短叠化（0.4 秒是 24,000 ticks）。已有旁白可用 `propose_narration` 建稿件候选。
3. 精修高光。用 `propose_primitive_scene` 让核心概念能分步读懂，优先把首次出现的颜色和位置延续到后续镜头。需要定调的片头、转折或参数化原理动画直接用 `propose_scene_template`（支持插入主画面轨空位或叠加轨，也支持传 `clipId` 原位替换已有主画/叠加轨片段并保留原 take）；**把已有手写画面换成模板时直接调 `propose_scene_template({ summary, clipId, templateId, props })`，不要再绕路先插片尾再调 `read_custom_scene_source` 与 `propose_custom_scene`**。表达独有机制时再用 `propose_custom_scene`。涉及同一切点的移片、调字幕和补转场放同一张卡；独立镜头分卡。读回已采用的骨架再引用新片段 ID。
4. 配音与对齐。确认骨架和读音词典已采用后，调 `batch_synthesize_narration({ syncVisualTrack: true })`，用 `durationByClip`、`visualSynced`、`clampedMainClips` 与 `beatsNeedRealign`（及 `beatsNeedRealignDetails`）核对真实时长与声画联动（真实配音变长自动顺延、变短自动收拢空白并同步收缩主画、整幕叠加、点状音效与铺满全片底乐/水印；被不透明原理模板完全遮挡的主画不受动画时长钳位、会正常收拢，其余主画被最小时长安全边界钳位时，多余时长保留为镜尾停顿并自动回退后续旁白防错位；含显式 `beats`/`stages` 的受影响模板需在采用后按新词时间戳用 `propose_scene_template({ clipId })` 原位重对齐；向创作者转述钳位或待重对齐片段时必须点名片段标题与时间范围，不得只说「N 个片段」）。工具未接通时分句用 `synthesize_narration`，按真实时长提议调整主画。预览切点、词锚与下一幕的气口。
5. 铺音乐和打点。配音时序稳定后，用 `propose_audio_package` 铺循环底乐，给少数关键变化加微音效并设置人声闪避。无声版用 `propose_silent_pacing` 排阅读时间。具体参数查 `timing_audio`。
6. 验收与交付。用 `inspect_frames` 一次传入多帧 `frameIndices`（拼图）逐幕看 PNG，不要逐帧重复调用；待审修改卡传 `cardId` 抽查投影，逐项修复后复检。如果宿主拒绝待审抽帧，按 `layout_qa` 走试看和采用后复检。用 `preflight_export` 检查目标画幅。作品可在工作台直接实时预览播放：除非创作者明确要求导出 MP4 或字幕文件，预检通过即可交付试看反馈，不要主动调用 `export_video`。严禁通过终端脚本（如 `python` / `swift` / `ffmpeg`）逐帧抽图或自行合成 MP4/音频；若导出失败或编码器未接通，直接如实汇报并指引创作者在工作台导出或配置。若创作者明确要求导出且预检无阻断，再调用 `export_subtitles` / `export_video` 并汇报实际文件路径、画幅和未决警告。

## 五套成片主题与字幕

用 `propose_timeline_edit` 提交 `set_visual_theme`，给 `visualTheme` 传完整色板、字体、`presetId` 和 `surfacePattern`。成片主题由作品决定，与工作台外观隔离。

| `presetId`       | 场景               | `surfacePattern` | `background` / `foreground` / `accent` | `fontFamily` |
| ---------------- | ------------------ | ---------------- | -------------------------------------- | ------------ |
| `cyber_dark`     | 暗底代码、深空系统 | `dots`           | #0b101b / #f8fafc / #38bdf8            | sans-serif   |
| `draft_paper`    | 手绘纸稿、科普     | `paper`          | #f7f3ea / #1c1917 / #d97706            | serif        |
| `blueprint`      | 工程蓝图、链路拆解 | `blueprint`      | #0d2542 / #e0f2fe / #38bdf8            | sans-serif   |
| `review_light`   | 同尺度数据对比     | `grid`           | #f4f6f9 / #0f172a / #10b981            | sans-serif   |
| `editorial_warm` | 论文精读、课程口播 | `clean`          | #fafaf7 / #18181b / #6366f1            | sans-serif   |

默认推荐 `subtitleStyle: "cinema"`。在旁白 `text` 写 `**缓存命中**` 只突出关键术语，默认使用成片强调色，可用 `subtitleHighlightColor` 调对比度。双语译文填在同一候选的 `secondaryText`，共享台词时间，导出时传 `bilingual: true`。复杂背景先压暗字幕下方，仍读不清时选择 `bar` 底条或 `pill` 胶囊。字号受画幅和行长影响，缩句后检查实帧。

## 接到返修反馈

用 `inspect_clip` 确认采用候选、元素、锁和锚点。若要把已有片段改用内置舞台或原理模板，直接调 `propose_scene_template({ summary, clipId, templateId, props })` 原位新增模板 take 并切换（保持时间范围不变、原 take 可切回），不要再绕 `read_custom_scene_source`；仅在局部微调自定义画面源码前才用 `read_custom_scene_source` 读取采用候选的 `path`（只限作品 `scenes/` 及暂存区）。若宿主尚未接通源码工具，请创作者提供目标源码。按反馈提议最小变动，复用无关镜头和候选。抽检修改点、前后切点与相连的词锚动作，复检问题涉及的画幅。

自检发现已提交的待审修改卡有缺陷需要重提时，在新的 `propose_*` 调用中传入 `supersedesCardId`（完整 `cardId` 或界面显示的 8 位短 ID）直接取代旧卡，不要再让创作者手动拒绝旧卡；若整张待审卡确定作废且无需替换，调用 `withdraw_change_card({ cardId, reason })` 主动撤回并写明原因。取代与撤回只令旧卡失效并退出试看，不会使任何改动生效。

时间轴使用整数 `60,000 ticks/s`。禁止直改 `linetest.json`、解锁定稿、访问作品外路径（含 `~/.linetest/config.json`）。所有改动走宿主校验的修改卡，创作者接受后生效；宿主可能按权限档自动接受并保留修改卡。遇到 `blocked_by_lock` 就停止该调整并报告片段。工具返回未接通或执行失败时，只报告实际完成的步骤。
