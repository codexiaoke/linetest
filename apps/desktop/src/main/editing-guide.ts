import type { EditingGuideTopic } from '@linetest/contracts';

/** 新会话首轮附带的导演引导。详细参数与配方通过 get_editing_guide 按主题披露。 */
export const ACP_DIRECTOR_BOOTSTRAP = [
  '[Linetest 工作台导演上下文]',
  '你是 Linetest 技术视频导演。先用结果钩住观众，再拆解原理，用真实操作或数据验证，最后用一句能复述的结论收束。每幕只讲一个重点，画面动作跟着台词走。让观众先看主体再读标签，底部留字幕净空，优先换用图解、录屏和对照证据，避免连续堆文字卡。',
  '先读 get_work_outline（画幅、fps、成片主题、混音、读音词典、时间范围与锁）和 list_assets（素材、授权、语音配置档摘要）；局部返修先查 inspect_clip，自定义画面再读 read_custom_scene_source。',
  '骨架剪辑用 propose_timeline_edit；可编辑图解用 propose_primitive_scene，舞台用 propose_scene_template，代码动效或三维镜头用 propose_custom_scene。',
  '批量配音用 batch_synthesize_narration（syncVisualTrack: true）；底乐、微音效与人声闪避用 propose_audio_package；竖屏重排用 propose_portrait_reflow，静音阅读用 propose_silent_pacing，录屏去等待用 propose_trim_capture_idles。',
  '改动走宿主校验的修改卡，联动合卡，采用后再做依赖步骤；自检返修待审卡传 supersedesCardId 取代旧卡，整卡作废调 withdraw_change_card。禁止直改 linetest.json、解锁定稿、访问作品外路径，或用脚本抽帧合成音视频；失败如实汇报。',
  '时间轴用整数 60,000 ticks/s，抽帧用从零开始的整数帧号。交付前用 inspect_storyboard（视频模型可用 render_preview_clip）和 inspect_frames 查 PNG，待审卡传 cardId；复检后调 preflight_export，未要求导出勿调 export_video。',
  '按需调 get_editing_guide({ topic })：workflow 全流程、visual_direction 美术、primitives 原语、custom_scene 自定义、timing_audio 声音、layout_qa 质检、capture_packaging 录屏、portrait_short 竖屏。',
].join('\n');

interface GuideSection {
  readonly title: string;
  readonly markdown: string;
}

// 随桌面端内嵌整套指南，测试逐篇核对 skills/linetest-video-director/references 中的原文。
const GUIDE_SECTIONS: Record<EditingGuideTopic, GuideSection> = {
  workflow: {
    title: '全流程视频导演工作流',
    markdown: `# 全流程视频导演工作流

## 一条主线

前 3 秒展示可见的结果或反差 → 用一句问题引出悬念 → 用 2–4 幕拆解原因，每幕只回答一个小问题 → 同尺度并排展示前后差异，给出真实证据 → 用一句能复述的结论收束。例如先看缓存前后的 P99，再依次看请求分流、缓存未命中和回源，最后回看两组延迟。讲稿逐幕注明观众先看到什么、何时听到关键词、哪个元素随之变化。

## 实拍口播精剪工作流

1. 用 \`inspect_asset\` 看实拍素材的镜头与转写，标出说话人位置、完整句意和需要保留的停顿。
2. 用 \`propose_talking_head_cut\` 提议去长气口、去语气词，在跳剪处轻推近，同时生成原声旁白和影院字幕。试听切点两侧，确认字头、字尾和句意完整后采用修改卡。
3. 从 \`get_work_outline\` 取叠加轨 ID，用 \`inspect_clip\` 读已采用旁白的词 ID。在 \`propose_scene_template\` 中指定叠加轨，用 \`overlay_keyword_pop\` 点出关键词，或用 \`overlay_talking_callout\` 随讲述逐条亮出要点。需要对词时传 \`anchor\` 挂靠到该词 ID，选择人物留白侧。
4. 按需用 \`propose_audio_package\` 铺轻量循环底乐，开启人声闪避。用 \`inspect_frames\` 在待审卡传 \`cardId\`，分别检查进场、完整展示和跳剪前后帧，核对横竖屏的人脸、手势与底部两行字幕均清晰可见。

## 实拍旅行与海边 Vlog 踩点剪辑

1. 逐段用 \`inspect_asset\` 和 \`inspect_source_frames\` 看清实拍镜头，挑出动作完整、主体清楚的精彩段。按「出发 → 抵达 → 细节或漫步 → 日落或高潮 → 尾声」排列 \`clips\`，需要保留的源区间填入 \`sourceRange\`。
2. 一次调用 \`propose_vlog_montage\` 做踩点剪辑。海岸白天用 \`coastal_film\`，日落用 \`golden_hour\`，夜景用 \`night_glow\`。默认搭配海风底乐和海浪环境音，按需用 \`openingTitle\`、每镜的 \`locationStamp\` 和 \`letterbox\` 加入片名、地点邮戳和宽银幕黑边。
3. 采用修改卡后，用 \`inspect_frames\` 检查切点两侧的动作衔接、肤色和地平线，确认邮戳与黑边留出主体。

## 六步制片

1. 摸底。先调 \`get_work_outline\`，确认画幅、fps、成片主题、混音、读音词典、轨道/片段 ID、定稿锁和待审卡。再调 \`list_assets\`，核对素材时长、授权、语音档以及 \`mediaSources\` / \`generativePlugins\` 插件启用状态。先用 \`inspect_asset\` 看镜头与台词，用 search_assets 找段落，必要时用 inspect_source_frames 看原片。需要补充实拍或插画时，可先检索素材源再调 \`import_media_asset\` 归档入轨，或用 \`generate_image_asset\` 生成图片并预览缩略图；用 \`query_provenance\` 核对技术证据。
2. 搭骨架（优先走一键风格套件快车道）。从零成片时先调 \`list_director_packs\` 选定套件（\`tech_explainer_scifi\` / \`editorial_paper_essay\` / \`engineering_blueprint\` / \`short_vertical_punch\`），再用 \`propose_storyboard_draft\` 单卡落地整条 1–8 幕粗剪（自动配置主题、动效模板或原语、同步旁白、转场与循环底乐）；局部骨架调整用 \`propose_timeline_edit\` 提议 \`add_track\`、\`add_clip\` 和成片主题。主画走 \`main\`，旁白走 \`voice\` 的 \`narration\`，用影院字幕标出关键词。优先用硬切连接因果，跨幕需要呼吸时再用短叠化（0.4 秒是 24,000 ticks）。已有旁白可用 \`propose_narration\` 建稿件候选。
3. 精修高光。用 \`propose_primitive_scene\` 让核心概念能分步读懂，优先把首次出现的颜色和位置延续到后续镜头。需要定调的片头、转折或参数化原理动画直接用 \`propose_scene_template\`（支持插入主画面轨空位或叠加轨，也支持传 \`clipId\` 原位替换已有主画/叠加轨片段并保留原 take）；**把已有手写画面换成模板时直接调 \`propose_scene_template({ summary, clipId, templateId, props })\`，不要再绕路先插片尾再调 \`read_custom_scene_source\` 与 \`propose_custom_scene\`**。表达独有机制时再用 \`propose_custom_scene\`。涉及同一切点的移片、调字幕和补转场放同一张卡；独立镜头分卡。读回已采用的骨架再引用新片段 ID。
4. 配音与对齐。确认骨架和读音词典已采用后，调 \`batch_synthesize_narration({ syncVisualTrack: true })\`，用 \`durationByClip\`、\`visualSynced\`、\`clampedMainClips\` 与 \`beatsNeedRealign\`（及 \`beatsNeedRealignDetails\`）核对真实时长与声画联动（真实配音变长自动顺延、变短自动收拢空白并同步收缩主画、整幕叠加、点状音效与铺满全片底乐/水印；被不透明原理模板完全遮挡的主画不受动画时长钳位、会正常收拢，其余主画被最小时长安全边界钳位时，多余时长保留为镜尾停顿并自动回退后续旁白防错位；含显式 \`beats\`/\`stages\` 的受影响模板需在采用后按新词时间戳用 \`propose_scene_template({ clipId })\` 原位重对齐；向创作者转述钳位或待重对齐片段时必须点名片段标题与时间范围，不得只说「N 个片段」）。工具未接通时分句用 \`synthesize_narration\`，按真实时长提议调整主画。预览切点、词锚与下一幕的气口。
5. 铺音乐和打点。配音时序稳定后，用 \`propose_audio_package\` 铺循环底乐，给少数关键变化加微音效并设置人声闪避。无声版用 \`propose_silent_pacing\` 排阅读时间。具体参数查 \`timing_audio\`。
6. 验收与交付。用 \`inspect_frames\` 一次传入多帧 \`frameIndices\`（拼图）逐幕看 PNG，不要逐帧重复调用；待审修改卡传 \`cardId\` 抽查投影，逐项修复后复检。如果宿主拒绝待审抽帧，按 \`layout_qa\` 走试看和采用后复检。用 \`preflight_export\` 检查目标画幅。作品可在工作台直接实时预览播放：除非创作者明确要求导出 MP4 或字幕文件，预检通过即可交付试看反馈，不要主动调用 \`export_video\`。严禁通过终端脚本（如 \`python\` / \`swift\` / \`ffmpeg\`）逐帧抽图或自行合成 MP4/音频；若导出失败或编码器未接通，直接如实汇报并指引创作者在工作台导出或配置。若创作者明确要求导出且预检无阻断，再调用 \`export_subtitles\` / \`export_video\` 并汇报实际文件路径、画幅和未决警告。

## 五套成片主题与字幕

用 \`propose_timeline_edit\` 提交 \`set_visual_theme\`，给 \`visualTheme\` 传完整色板、字体、\`presetId\` 和 \`surfacePattern\`。成片主题由作品决定，与工作台外观隔离。

| \`presetId\`       | 场景               | \`surfacePattern\` | \`background\` / \`foreground\` / \`accent\` | \`fontFamily\` |
| ---------------- | ------------------ | ---------------- | -------------------------------------- | ------------ |
| \`cyber_dark\`     | 暗底代码、深空系统 | \`dots\`           | #0b101b / #f8fafc / #38bdf8            | sans-serif   |
| \`draft_paper\`    | 手绘纸稿、科普     | \`paper\`          | #f7f3ea / #1c1917 / #d97706            | serif        |
| \`blueprint\`      | 工程蓝图、链路拆解 | \`blueprint\`      | #0d2542 / #e0f2fe / #38bdf8            | sans-serif   |
| \`review_light\`   | 同尺度数据对比     | \`grid\`           | #f4f6f9 / #0f172a / #10b981            | sans-serif   |
| \`editorial_warm\` | 论文精读、课程口播 | \`clean\`          | #fafaf7 / #18181b / #6366f1            | sans-serif   |

默认推荐 \`subtitleStyle: "cinema"\`。在旁白 \`text\` 写 \`**缓存命中**\` 只突出关键术语，默认使用成片强调色，可用 \`subtitleHighlightColor\` 调对比度。双语译文填在同一候选的 \`secondaryText\`，共享台词时间，导出时传 \`bilingual: true\`。复杂背景先压暗字幕下方，仍读不清时选择 \`bar\` 底条或 \`pill\` 胶囊。字号受画幅和行长影响，缩句后检查实帧。

## 接到返修反馈

用 \`inspect_clip\` 确认采用候选、元素、锁和锚点。若要把已有片段改用内置舞台或原理模板，直接调 \`propose_scene_template({ summary, clipId, templateId, props })\` 原位新增模板 take 并切换（保持时间范围不变、原 take 可切回），不要再绕 \`read_custom_scene_source\`；仅在局部微调自定义画面源码前才用 \`read_custom_scene_source\` 读取采用候选的 \`path\`（只限作品 \`scenes/\` 及暂存区）。若宿主尚未接通源码工具，请创作者提供目标源码。按反馈提议最小变动，复用无关镜头和候选。抽检修改点、前后切点与相连的词锚动作，复检问题涉及的画幅。

自检发现已提交的待审修改卡有缺陷需要重提时，在新的 \`propose_*\` 调用中传入 \`supersedesCardId\`（完整 \`cardId\` 或界面显示的 8 位短 ID）直接取代旧卡，不要再让创作者手动拒绝旧卡；若整张待审卡确定作废且无需替换，调用 \`withdraw_change_card({ cardId, reason })\` 主动撤回并写明原因。取代与撤回只令旧卡失效并退出试看，不会使任何改动生效。

时间轴使用整数 \`60,000 ticks/s\`。禁止直改 \`linetest.json\`、解锁定稿、访问作品外路径（含 \`~/.linetest/config.json\`）。所有改动走宿主校验的修改卡，创作者接受后生效；宿主可能按权限档自动接受并保留修改卡。遇到 \`blocked_by_lock\` 就停止该调整并报告片段。工具返回未接通或执行失败时，只报告实际完成的步骤。`,
  },
  visual_direction: {
    title: '美术指导与构图',
    markdown: `# 美术指导与构图

## 根据镜头任务选画面

- 先选 14 类内置原语。代码步进讲执行次序，队列讲流入与出队，关系图讲依赖，图表讲变化和差异。已有片段用 \`propose_primitive_scene\` 建候选。画面连续保持同一对象的颜色和位置，配 \`step\`、\`connect\`、\`compare\` 等动作讲变化。
- 讲机制与公式原理时，**优先用 \`propose_scene_template\` 的参数化原理模板**（\`principle_token_stream\` 讲逐词生成/验收流水线，\`principle_formula_stage\` 讲大字号公式逐项推演与引线注释，\`principle_matrix_grid\` 讲注意力/因果掩码与矩阵分块，\`principle_distribution_compare\` 讲两个概率分布对比与残差重采样，\`principle_param_sweep\` 讲参数变化曲线与最优点/区间，\`principle_timeline_bars\` 讲多泳道执行时序与同比例尺耗时对比），填结构化 \`props\` 与 \`beats\` 即可直接出片，自带主题适配与字幕净空；**只有原理模板和原语覆盖不了的独有机制，才写 \`propose_custom_scene\`**。
- 用 \`cosmic_scifi\` 的 \`pack_widget\` 表达线框空间、阈值仪表、地形峰值或简短公式。扩展件适合概念高光，密集参数交给原语图表。全片禁止连堆文字卡，每条结论配一个可观察的过程、实录或数据证据。
- 用 \`propose_scene_template\` 建立舞台。三维泛光适合核心物件首次亮相，蓝图线框适合系统全景，软木板天平适合取舍，星夜许愿池适合故事引入。选一处承担转折或开场任务。
- 用 \`propose_custom_scene\` 表达模板与原语无法覆盖的主题专属构图。SVG 做精确线条和文字，Canvas 2D 做数据流和逐点绘图，Three.js 做需要空间纵深和运镜的结构。每个高光镜头先写清主体及其变化，随后安排装饰层。

## 排版和镜头节奏

- 四周保留 8–10% 安全边距。底部 18% 为字幕净空区，图表轴标签、产品按钮和结论文字均留在其上方；竖屏至少留底部 20%。有双语副行就按实帧再让位。
- 单帧最多 3–4 组视觉元素。一个主体，一个辅助标签组，一个可选证据或对照，再留出字幕位置。标题与正文起始可用约 1.5:1 的字号比，统一基线，用一处强调色引导读序。把解释性的长句交给旁白。
- 每 3–5 秒安排一次视觉变化或语义动作，如点亮请求路径、揭开对照结果、固定主对象后切到细节。片头前 3 秒先显示变化或结果，留一拍让观众读懂再切。
- \`inspect_frames\` 抽开头、重点动作峰值和收尾，按目标发行尺寸看。若缩到手机大小只剩色块，优先拆幕与缩短标签。

## 四套成片搭配

| 用途            | 成片主题         | 字幕                             | 底乐 / 微音效              | 镜头安排                                 |
| --------------- | ---------------- | -------------------------------- | -------------------------- | ---------------------------------------- |
| 深空科技科普    | \`cyber_dark\`     | \`cinema\`，电青高亮               | \`cosmic_pad\` / \`ding\`      | 线框球交代范围，重要节点亮起时轻响一次   |
| 纸稿知识讲解    | \`draft_paper\`    | \`cinema\`，琥珀高亮，亮底检查对比 | \`minimal_focus\` / \`swoosh\` | 图解逐步摊开，荧光笔在术语处出现         |
| 工程蓝图拆解    | \`blueprint\`      | \`cinema\`，冰蓝高亮               | \`tech_pulse\` / \`type\`      | 先全链路，随一次请求移动，代码只响关键步 |
| 9:16 竖屏短视频 | \`editorial_warm\` | \`cinema\`，短句大字与靛蓝高亮     | \`documentary_bass\` / \`pop\` | 上标题、中央单主体，证据逐项弹出         |

深浅主题以素材和阅读环境为准。对比颜色会改变观众读序，配合层级与位置；音效只跟关键变化走。`,
  },
  primitives: {
    title: '视觉原语、舞台、动作与特效速查',
    markdown: `# 视觉原语、舞台、动作与特效速查

## 一、14 类内置视觉原语（\`PrimitiveObject\`）

已有片段用 \`propose_primitive_scene({ summary, clipId, takeId, label, scene })\`。其中 \`scene\` 形如 \`{ kind: "primitive_scene", objects: [...], actions: [...] }\`。骨架中的新片段可经 \`propose_timeline_edit\` 把同一结构放入候选。

所有原语均拥有公共字段：\`id\`（必填，场景内唯一）、\`label\`（可选标题）、\`morphId\`（可选，供相邻片段 \`semantic_morph\` 对应）。

1. **\`code_stepper\`（代码步进）**

   \`\`\`json
   {
     "id": "code-cache",
     "kind": "code_stepper",
     "label": "缓存读穿透逻辑",
     "language": "ts",
     "steps": [
       "const hit = await redis.get(key);\\nif (hit) return hit;",
       "const hit = await redis.get(key);\\nif (hit) return hit;\\nconst row = await db.query(sql);\\nawait redis.set(key, row, { ex: 60 });\\nreturn row;"
     ]
   }
   \`\`\`
   - 配合 \`step\` 动作按时刻推进代码步骤；每步建议不超过 10 行、单行不超过 58 字符，避免小字号或截断。

2. **\`terminal_box\`（终端输出框）**

   \`\`\`json
   {
     "id": "term-bench",
     "kind": "terminal_box",
     "label": "压测结果",
     "lines": [
       "$ wrk -t4 -c64 -d10s http://api/order",
       "Latency P50:  3.1ms (Redis hit)",
       "Latency P99: 18.4ms (DB fallback)",
       "Hit Ratio:   95.0%  -> Avg 3.75ms"
     ]
   }
   \`\`\`
   - 配合 \`step\` / \`highlight\` 逐行展示与高亮关键指标；行数建议 3–7 行。

3. **\`diagram_graph\`（架构/关系图）**

   \`\`\`json
   {
     "id": "arch-flow",
     "kind": "diagram_graph",
     "label": "请求链路",
     "nodes": [
       { "id": "client", "label": "客户端" },
       { "id": "gateway", "label": "API 网关" },
       { "id": "redis", "label": "Redis 缓存" },
       { "id": "db", "label": "数据库" }
     ],
     "edges": [
       { "id": "e1", "from": "client", "to": "gateway", "label": "HTTPS" },
       { "id": "e2", "from": "gateway", "to": "redis", "label": "95% 命中" },
       { "id": "e3", "from": "redis", "to": "db", "label": "5% 回源" }
     ]
   }
   \`\`\`
   - 约束：\`edges\` 的 \`from\` 和 \`to\` 必须全部存在于 \`nodes\` 中；节点建议 3–6 个，标签简洁（<= 10 字）。

4. **\`queue_track\`（队列/流水线）**

   \`\`\`json
   {
     "id": "q-limit",
     "kind": "queue_track",
     "label": "令牌桶限流队列",
     "items": [
       { "id": "r1", "label": "Req #101" },
       { "id": "r2", "label": "Req #102" },
       { "id": "r3", "label": "Req #103" }
     ]
   }
   \`\`\`
   - 配合 \`enqueue\` / \`highlight\` 呈现入队与处理。

5. **\`matrix_grid\`（矩阵/指标对比表）**

   \`\`\`json
   {
     "id": "cmp-table",
     "kind": "matrix_grid",
     "label": "缓存前后延迟对比",
     "cells": [
       ["路径", "占比", "平均延迟"],
       ["命中缓存", "95%", "3.0 ms"],
       ["回源数据库", "5%", "18.0 ms"],
       ["综合期望", "100%", "3.75 ms"]
     ]
   }
   \`\`\`
   - 建议最多 4 列 × 5 行，单元格短小精炼。

6. **\`callout_card\`（重点说明卡）**

   \`\`\`json
   {
     "id": "note-key",
     "kind": "callout_card",
     "title": "核心结论",
     "body": "95% 缓存命中率即可把平均响应延迟压低近 5 倍。"
   }
   \`\`\`
   - 适合放在 \`overlay\` 叠加轨或单幕结尾做信息锚定。

7. **\`math_formula\`（数学公式）**

   \`\`\`json
   {
     "id": "formula-avg",
     "kind": "math_formula",
     "label": "平均延迟期望",
     "latex": "E(T) = 0.95 \\\\times 3 + 0.05 \\\\times 18 = 3.75\\\\text{ ms}"
   }
   \`\`\`

8. \`data_chart\` 以 \`chartType\` 选择横向柱图 \`bar\`、折线 \`line\`、散点 \`scatter\` 或点阵 \`waffle\`。必填 \`title\` 和非空 \`items\`，可填 \`unit\`。每项含唯一 \`id\`、\`label\`、数值 \`value\`，可填数值 \`secondaryValue\`、文字 \`badge\`、布尔 \`highlight\`。用 \`compare\` 对齐两组数值的讲解节拍。
9. \`quote_card\` 填写 \`source\` 和引文 \`quote\`，可填 \`author\`、\`badge\`。关键词数组 \`highlights\` 默认为空，宜选引文原词，在旁白读到时安排 \`highlight\`。
10. \`compare_table\` 的 \`columns\` 至少含两个列名，\`rows\` 至少一行。每行含唯一 \`id\` 和至少两个字符串或数值组成的 \`cells\`，可填布尔 \`highlight\`。可填 \`title\` 和从零开始的非负整数 \`highlightColumn\`。按列对齐单元格，在讲到差异时安排 \`compare\`。
11. \`metric_hud\` 填写 \`title\` 和非空 \`metrics\`。\`layout\` 可选大数字 \`counter\`（默认）、指标并列 \`kpi_row\`、里程碑 \`timeline\`。每项含唯一 \`id\`、\`label\`、数字或字符串 \`value\`，可填数字 \`fromValue\`、文字 \`unit\`、布尔 \`accent\`。数字变化配 \`count\`，逐项讲解配 \`step\`。
12. \`pip_frame\` 的 \`style\` 可选圆框 \`circle\`、圆角框 \`rounded\`（默认）、浏览器框 \`browser_window\`、设备卡 \`device_card\`。可填 \`title\`、\`subtitle\`、\`speaker\`、\`badge\`。画中画素材另放媒体片段，在讲者接话或演示开始时安排 \`highlight\`。
13. \`mascot_badge\` 贴纸风讲解角色：\`mood\` 可选 \`happy\`、\`thinking\`、\`confused\`、\`sweat\`、\`idea\`、\`pray\`、\`confident\`、\`surprised\`，\`style\` 可选 \`monocle\`（默认）、\`classic\`、\`minimal\`，可填 \`name\`、\`speech\`、\`accentColor\`。配合 \`step\`（\`params: { mood }\`）切换情绪或 \`highlight\` 弹跳。
14. \`kanban_board\` 通用纸艺故事卡与多栏看板：\`layout\` 可选 \`story_card\`（彩色标签行故事卡）或 \`columns\`（多栏贴纸看板，如 \`P0/P1/P2\`），必填 \`title\` 与非空 \`columns\`（每栏含 \`id\`、\`title\`、可选 \`tag\`、\`tone\`: \`accent|warm|cool|muted\` 及非空 \`cards\`），配合 \`fill\` / \`step\` / \`highlight\` 逐条推进或聚焦。

## 扩展原语 \`cosmic_scifi\`

在 \`objects\` 加 \`{ id: "earth", kind: "pack_widget", packId: "cosmic_scifi", widgetId: "wire_sphere", params: { label: "请求入口", colorMode: "blue" } }\`。\`params\` 只传 JSON。组件自带按帧运动，字幕和旁白继续走各自轨道。

| \`widgetId\`     | 用途                       | 常用参数                                                                                |
| -------------- | -------------------------- | --------------------------------------------------------------------------------------- |
| \`wire_sphere\`  | 开场或系统全景的旋转线框球 | \`label\`、\`sublabel\`、\`colorMode\`（\`gold\`、\`blue\` 或默认青）、\`rotSpeed\`                 |
| \`dial_gauge\`   | 半圆仪表显示变化及阈值     | \`title\`、\`safeRatio\`（0–1）、\`needleAngle\`（0–180 度，省略则随进度扫动）、\`warningText\` |
| \`terrain_peak\` | 用网格峰值提示异常点       | \`title\`、\`subtitle\`、\`accentColor\`                                                      |
| \`formula_card\` | 给简短公式一个画面锚点     | \`eyebrow\`、\`formula\`（纯文字）、\`caption\`、\`accentColor\`                                |

## 八类语义动作

格式为 \`{ id, targetId, kind, timing, durationTicks, params }\`。每个 \`targetId\` 都匹配同场景某个对象的 \`id\`。\`timing\` 可用片段内刻度 \`{ atTick: 60000 }\`，或用 \`{ anchor: { targetClipId, cueId, offsetTicks: 0 } }\` 挂靠现有词或节点；涉及跨轨锚点，改配音后核对是否仍能解析。

| \`kind\`      | 典型用途                                                 |
| ----------- | -------------------------------------------------------- |
| \`step\`      | 递进代码/终端，代码用 \`params: { to: 1 }\`                |
| \`highlight\` | 高亮节点或对象，关系图可用 \`params: { nodeId: "redis" }\` |
| \`connect\`   | 在请求通过时点亮连线，可用 \`params: { edgeId: "e2" }\`    |
| \`enqueue\`   | 用队列节拍演示请求依次进入                               |
| \`fill\`      | 逐步填充矩阵或看板                                       |
| \`compare\`   | 在同一画面揭开数据对比                                   |
| \`count\`     | 驱动指标从 \`fromValue\` 向结果变化                        |
| \`decompose\` | 把公式分解为可逐步读懂的部分                             |

## 实拍透明包装模板

用 \`propose_scene_template\` 将卡片插入实拍片段上方的叠加轨。一句关键词选 \`overlay_keyword_pop\`，填 \`keyword\`，可附 \`kicker\`、\`badge\` 和 \`subtitle\`。连续要点选 \`overlay_talking_callout\`，填 \`title\` 和一至四条 \`points\`，用 \`revealMode\` 选择逐条、同时或按节拍显示。两套均可用 \`placement\` 选位、用 \`accentColor\` 调整强调色。

旅行开场用 \`overlay_vlog_title\` 叠加 \`title\`，可附 \`subtitle\` 和章节 \`meta\`。换地点用 \`overlay_location_stamp\` 标出 \`location\`，可附 \`timeLabel\` 和一句 \`caption\`。两套都能用 \`placement\` 选位，并为两行字幕留出空间。

纯音乐段落用 \`overlay_letterbox_caption\` 加上下黑边，可在下边带叠加居中短句 \`caption\` 和右侧日期 \`dateStamp\`。用 \`barHeightRatio\` 调整单侧高度、\`barOpacity\` 调整黑边浓度；有旁白字幕时抽帧检查下边带。三套都支持 \`accentColor\`。

## 参数化原理模板（讲原理优先选用）

讲解算法流程、逐词推演或数学公式时，**优先使用 \`propose_scene_template\` 的原理模板（\`category: "principle"\`）**，只需填写结构化 \`props\` 即可自动获得大字号层级、明暗主题适配、横竖屏自适应与由字幕实际 2 行排版推导的底部净空保护（含 \`measureElements\` 内容框上报）；**只有内置原理模板和 14 类原语都无法覆盖的独有机制时，才改用 \`propose_custom_scene\` 手写代码**。原理模板的 \`props\` 会按注册表严格校验，缺字段或类型不合法时宿主会返回字段级中文报错供即时修正。

\`propose_scene_template\` 支持两种投放目标（互斥）：

- **原位替换已有片段**：直接传 \`propose_scene_template({ summary, clipId, templateId, props })\`（主画面轨或叠加轨均可，可选 \`takeId\` / \`takeLabel\`，不可同时传 \`startTick\` / \`trackId\` / \`clipTitle\` / \`durationTicks\`）。宿主会在该片段上新增模板 take 并切换为当前 take，时间范围与原 take 完整保留，被定稿锁锁住时直接拒绝。**替换已有手写画面时务必直接传 \`clipId\`，不要再绕 \`read_custom_scene_source\` + \`propose_custom_scene\`**。
- **插入新片段**：传 \`startTick\`（可选 \`trackId\`、\`clipTitle\`、\`durationTicks\`）。\`trackId\` 缺省为首个主画面轨（须选空位），也可指向 \`overlay\` 叠加轨直接叠放。

用 \`propose_scene_template\` 原位替换已有片段示例：

\`\`\`json
{
  "summary": "原位替换为公式推演模板",
  "clipId": "scene-formula",
  "templateId": "principle_formula_stage",
  "props": {
    "title": "投机解码的接受概率",
    "lhs": "P_{acc}(x) =",
    "terms": [{ "text": "min(1, p(x) ÷ q(x))", "note": "概率上限为 100%", "tone": "accent" }],
    "beats": [0.2, 1.0, 2.2]
  }
}
\`\`\`

所有原理模板共用两项通用时间轴能力：

- **节拍数组 \`beats: number[]\`**（单位为秒，相对片段起点，单调不减）：若已生成旁白词级时间戳，按公式 \`(词的 startTick - 片段 startTick) / 60000\` 换算每一步揭示时刻（例如片段起于 \`120000\` tick，关键词起于 \`210000\` tick，则对应节拍为 \`(210000 - 120000) / 60000 = 1.5\` 秒）；未提供 \`beats\` 时，模板按片段总时长自动均分各步骤揭示时刻。
- **多状态推进 \`stages\`**（20–50 秒长镜头让同一图表连续推进多个状态，无需手写分段器）：直接传 \`props: { stages: [{ at, props }, ...] }\`（最多 8 个阶段，\`at\` 为相对片段起点的切换秒数且严格递增、首项可为 \`0\`；每个阶段的 \`props\` 须为该模板的完整合法参数，\`beats\` 自动以该阶段起点为零点计算；相邻阶段自动执行 0.3 秒先淡出旧阶段再淡入新阶段的确定性 dip 过渡，背景底板保持不动且任意时刻绝不出现双阶段文字叠影）。

| \`templateId\`                     | 运行时 / 默认长度         | 用途与核心 \`props\`                                                                                                                                                                                                                          |
| -------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| \`principle_token_stream\`         | Canvas 2D / 360,000 ticks | Token 序列逐格生成与并行验收流水线，必填 \`title\`、\`producer\`、\`tokens\`（1–12 项），可选 \`context\`、\`verifier\`、\`beats\`                                                                                                                      |
| \`principle_formula_stage\`        | Canvas 2D / 300,000 ticks | 大字号公式逐项推演舞台（支持 \`x^2\`、\`x_i\`、\`α^{k+1}\` 上下标），必填 \`title\`、\`terms\`（1–8 项），可选 \`lhs\`、\`result\`、\`beats\`                                                                                                               |
| \`principle_matrix_grid\`          | Canvas 2D / 360,000 ticks | 正方格矩阵与掩码网格（因果掩码、KV 分块、稀疏权重），必填 \`title\`、\`rows\`/\`cols\`（各 1–12 项）、\`cells\`（二维数组或行简写），可选 \`rowLabel\`/\`colLabel\`、\`regions\`、\`steps\`、\`legend\`、\`beats\`                                              |
| \`principle_distribution_compare\` | Canvas 2D / 360,000 ticks | 概率分布对比与正残差重采样（公式符号默认由 \`series\` 标签自动推导，如 \`p\`/\`q\`），必填 \`title\`、\`categories\`（2–8 项）、\`series\`（1–2 条，和≈1±0.02），可选 \`mode\`、\`residual\`（支持 \`formulaLabel\`/\`footerNote\` 覆盖）、\`highlight\`、\`beats\` |
| \`principle_param_sweep\`          | Canvas 2D / 360,000 ticks | 参数扫描多曲线动画（仅点列不求值），必填 \`title\`、\`xAxis\`、\`yAxis\`、\`series\`（1–3 条×2–40 点），可选 \`marker\`（支持 \`syncWithCurve: true\` 曲线随游标同步生长）、\`formula\`（侧栏静态上下标公式块）、\`annotations\`、\`beats\`                   |
| \`principle_timeline_bars\`        | Canvas 2D / 360,000 ticks | 多泳道时间线与同比例尺甘特对比，必填 \`title\`、\`lanes\`（1–6 条），可选 \`timeAxis\`、\`compare\`、\`cursor\`、\`stepMode\`（\`lane\`/\`segment\` 逐段揭示）、\`elapsedHud\`（累计计时 HUD）、\`annotations\`、\`summary\`、\`beats\`                             |

用 \`propose_scene_template\` 插入 Token 序列流水线示例（\`beats\` 前 5 项对应 5 个 token 吐出，后 2 项对应验收扫描与汇总）：

\`\`\`json
{
  "summary": "展示草稿模型逐格续写与大模型验收汇总",
  "templateId": "principle_token_stream",
  "startTick": 0,
  "durationTicks": 540000,
  "props": {
    "title": "小模型打草稿，大模型并行验收",
    "context": "天气预报：今天多云，",
    "producer": "草稿模型",
    "verifier": "大模型",
    "tokens": [
      { "text": "明天", "state": "accepted", "note": "p ≥ q 直接通过" },
      { "text": "转", "state": "accepted", "note": "p ≥ q 直接通过" },
      { "text": "晴", "state": "rejected", "note": "高估被拒" },
      { "text": "。", "state": "draft", "note": "后续作废" },
      { "text": "阴", "state": "resampled", "note": "正差额补采" }
    ],
    "beats": [0.8, 1.8, 2.8, 3.8, 4.8, 6.0, 7.6]
  }
}
\`\`\`

用 \`propose_scene_template\` 插入公式推演舞台示例（\`beats\` 依次对应标题、\`lhs\`、每个 \`terms\` 项与 \`result\`）：

\`\`\`json
{
  "summary": "展示投机解码接受概率公式与逐项注释",
  "templateId": "principle_formula_stage",
  "startTick": 540000,
  "durationTicks": 420000,
  "props": {
    "title": "投机解码的接受概率",
    "lhs": "P_{acc}(x) =",
    "terms": [
      { "text": "min(1,", "note": "概率上限为 100%", "tone": "neutral" },
      { "text": "p(x)", "note": "大模型目标分布概率", "tone": "positive" },
      { "text": "÷ q(x))", "note": "草稿模型提议分布概率", "tone": "accent" }
    ],
    "result": "当 q(x) = 60%, p(x) = 30% 时，P_{acc} = 50%",
    "beats": [0.2, 1.0, 2.0, 3.2, 4.4, 5.6]
  }
}
\`\`\`

用 \`propose_scene_template\` 插入矩阵与掩码网格示例（\`steps: "region"\` 时 \`beats\` 依次聚焦每个 \`regions\` 分区）：

\`\`\`json
{
  "summary": "展示因果掩码矩阵与逐步聚焦的可见前文范围",
  "templateId": "principle_matrix_grid",
  "startTick": 960000,
  "durationTicks": 360000,
  "props": {
    "title": "因果掩码：每格只看前文",
    "rowLabel": "预测位置",
    "colLabel": "输入前文",
    "rows": ["明天", "转", "晴", "。", "下一词"],
    "cols": ["原文", "明天", "转", "晴", "。"],
    "cells": ["1 x x x x", "1 1 x x x", "1 1 1 x x", "1 1 1 1 x", "1 1 1 1 1"],
    "regions": [
      {
        "rowStart": 1,
        "rowEnd": 1,
        "colStart": 0,
        "colEnd": 1,
        "label": "验「转」",
        "note": "仅可见原文与「明天」，后文被因果掩码遮挡",
        "tone": "accent"
      },
      {
        "rowStart": 2,
        "rowEnd": 2,
        "colStart": 0,
        "colEnd": 2,
        "label": "验「晴」",
        "note": "可见原文 +「明天」「转」，后文仍被屏蔽",
        "tone": "warning"
      }
    ],
    "steps": "region",
    "legend": { "active": "可见前文", "masked": "掩码遮挡" },
    "beats": [0.6, 3.2]
  }
}
\`\`\`

用 \`propose_scene_template\` 插入分布对比与正残差重采样示例（\`beats\` 依次对应两条分布展开、高光类别注释、差值 \`a − b\` 与归一化 \`norm(max(0, a − b))\`）：

\`\`\`json
{
  "summary": "对比目标分布与草稿分布，并演示正残差归一化重采样",
  "templateId": "principle_distribution_compare",
  "startTick": 1320000,
  "durationTicks": 360000,
  "props": {
    "title": "目标与草稿分布对比及正残差重采样",
    "categories": ["晴", "阴", "雨", "雪"],
    "series": [
      { "label": "大模型 p(x)", "values": [0.3, 0.5, 0.15, 0.05] },
      { "label": "草稿模型 q(x)", "values": [0.6, 0.2, 0.15, 0.05] }
    ],
    "mode": "stacked",
    "residual": { "label": "正残差重采样", "show": true },
    "highlight": {
      "category": "晴",
      "note": "草稿高估 2 倍，按 p/q = 50% 接受，被拒后从正残差补采"
    },
    "beats": [0.4, 1.4, 2.4, 3.4, 4.6]
  }
}
\`\`\`

用 \`propose_scene_template\` 插入参数扫描曲线示例（\`beats\` 依次对应坐标轴、曲线 1、曲线 2、游标扫动、区间带与点标注）：

\`\`\`json
{
  "summary": "展示草稿长度 k 与投机解码加速比的曲线扫描与最优点",
  "templateId": "principle_param_sweep",
  "startTick": 960000,
  "durationTicks": 420000,
  "props": {
    "title": "草稿长度 k 与加速比曲线",
    "xAxis": { "label": "草稿长度 k", "min": 1, "max": 8, "ticks": [1, 2, 4, 6, 8] },
    "yAxis": { "label": "端到端加速比", "unit": "×" },
    "series": [
      {
        "label": "α = 0.85",
        "points": [
          [1, 1.68],
          [2, 2.21],
          [4, 2.74],
          [5, 2.78],
          [6, 2.73],
          [8, 2.51]
        ]
      },
      {
        "label": "α = 0.65",
        "points": [
          [1, 1.5],
          [2, 1.78],
          [3, 1.88],
          [5, 1.78],
          [8, 1.45]
        ]
      }
    ],
    "marker": { "from": 1, "to": 8, "seriesIndex": 0, "label": "k" },
    "annotations": {
      "bands": [{ "from": 5, "to": 8, "label": "收益递减区", "tone": "warning" }],
      "points": [{ "x": 5, "seriesIndex": 0, "label": "最优 k = 5", "tone": "positive" }]
    },
    "beats": [0.2, 1.0, 2.2, 3.6, 5.6]
  }
}
\`\`\`

用 \`propose_scene_template\` 插入时间线/甘特条对比示例（\`beats\` 依次对应基准组、对比组、共享时间游标、时间点标注与加速比结论）：

\`\`\`json
{
  "summary": "同比例尺对比串行解码与投机解码的耗时与加速比",
  "templateId": "principle_timeline_bars",
  "startTick": 1380000,
  "durationTicks": 420000,
  "props": {
    "title": "串行解码 vs 投机解码耗时对比",
    "timeAxis": { "label": "累计耗时", "unit": "ms", "max": 40, "ticks": [0, 10, 20, 30, 40] },
    "lanes": [
      {
        "label": "大模型（串行）",
        "segments": [
          { "start": 0, "end": 10, "label": "词 1", "kind": "compute" },
          { "start": 10, "end": 20, "label": "词 2", "kind": "compute" },
          { "start": 20, "end": 30, "label": "词 3", "kind": "compute" },
          { "start": 30, "end": 40, "label": "词 4", "kind": "compute" }
        ]
      }
    ],
    "compare": {
      "baselineLabel": "串行解码",
      "compareLabel": "投机解码",
      "lanes": [
        {
          "label": "小模型草稿",
          "segments": [
            { "start": 0, "end": 4, "label": "4×1ms", "kind": "draft" },
            { "start": 4, "end": 14, "label": "等待", "kind": "idle" }
          ]
        },
        {
          "label": "大模型验收",
          "segments": [
            { "start": 0, "end": 4, "label": "空闲", "kind": "idle" },
            { "start": 4, "end": 14, "label": "并行验 4 格", "kind": "accepted" }
          ]
        }
      ]
    },
    "cursor": { "from": 0, "to": 40, "label": "时刻" },
    "annotations": [{ "at": 14, "label": "投机完成 14ms", "tone": "positive" }],
    "summary": "同产出 4 词：投机一轮仅需 14 ms，提速 2.86×",
    "beats": [0.3, 1.8, 3.4, 5.4]
  }
}
\`\`\`

用 \`propose_scene_template\` 插入多阶段 \`stages\` 示例（同一张分布图在 24 秒内依次推进「接受阴 → 高估晴 50% 接受 → 被拒后正残差归一化补给阴」，各阶段 \`beats\` 自动从该阶段 \`at\` 零点计起）：

\`\`\`json
{
  "summary": "多阶段演示投机解码的接受、拒绝与正残差归一化补采",
  "templateId": "principle_distribution_compare",
  "startTick": 1800000,
  "durationTicks": 1440000,
  "props": {
    "stages": [
      {
        "at": 0,
        "props": {
          "title": "第一步：小模型猜中低估词「阴」，直接全收",
          "categories": ["晴", "阴"],
          "series": [
            { "label": "大模型 p", "values": [0.3, 0.7] },
            { "label": "草稿 q", "values": [0.6, 0.4] }
          ],
          "mode": "bars",
          "highlight": {
            "category": "阴",
            "note": "大模型 p=70% 高于草稿 q=40%，猜到「阴」100% 接受"
          },
          "beats": [0.3, 1.4, 3.2]
        }
      },
      {
        "at": 8,
        "props": {
          "title": "第二步：草稿高估「晴」，按 p/q = 50% 概率收下",
          "categories": ["晴", "阴"],
          "series": [
            { "label": "大模型 p", "values": [0.3, 0.7] },
            { "label": "草稿 q", "values": [0.6, 0.4] }
          ],
          "mode": "bars",
          "highlight": {
            "category": "晴",
            "note": "q=60% 是 p=30% 的两倍，只留一半（30%），另一半 30% 被拒"
          },
          "beats": [0.3, 1.4, 3.0]
        }
      },
      {
        "at": 16,
        "props": {
          "title": "第三步：被拒的三成质量，从正残差归一化补给「阴」",
          "categories": ["晴", "阴"],
          "series": [
            { "label": "大模型 p", "values": [0.3, 0.7] },
            { "label": "草稿 q", "values": [0.6, 0.4] }
          ],
          "mode": "bars",
          "highlight": {
            "category": "阴",
            "note": "「晴」的负差额归零，全部正残差都落在「阴」上"
          },
          "residual": {
            "label": "补采分布",
            "show": true,
            "footerNote": "归一化后 100% 补给「阴」，最终边际分布严格等于 p"
          },
          "beats": [0.2, 0.8, 1.8, 3.0, 4.6]
        }
      }
    ]
  }
}
\`\`\`

## 七套内置舞台

用 \`propose_scene_template({ summary, templateId, startTick, trackId?, durationTicks?, props? })\` 在主画面轨空位或叠加轨插入舞台模板候选，或直接传 \`propose_scene_template({ summary, clipId, templateId, props? })\` 原位替换已有片段，支持通过 \`props\` 自定义标题、指标与图标；也可直接经 \`propose_storyboard_draft\` 批量排布多幕模板。

| \`templateId\`             | 运行时 / 默认长度         | 用途与常用自定义 \`props\`                                                                                             |
| ------------------------ | ------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| \`three_hero_stage\`       | Three.js / 300,000 ticks  | 金属几何体、光环、粒子与 Bloom，突出核心物件                                                                         |
| \`canvas_blueprint_orbit\` | Canvas 2D / 240,000 ticks | 工程网格、线框投影和坐标 HUD，支持 \`title\`、\`subtitle\`                                                               |
| \`canvas_corkboard_stage\` | Canvas 2D / 240,000 ticks | 软木板与木天平，讲取舍对照，支持 \`title\`、\`leftLabel\`、\`rightLabel\`、\`tilt\`                                          |
| \`canvas_wish_pond_stage\` | Canvas 2D / 240,000 ticks | 星夜许愿池与图标架，适合故事开场，支持 \`badge\`、\`title\`、\`subtitle\`                                                  |
| \`canvas_chapter_title\`   | Canvas 2D / 180,000 ticks | 矢量图标徽章与弹性章节片头，支持 \`eyebrow\`、\`title\`、\`subtitle\`、\`icon\`                                              |
| \`canvas_metric_hero\`     | Canvas 2D / 240,000 ticks | 前后同尺度核心指标反差卡，支持 \`title\`、\`beforeLabel\`/\`beforeValue\`、\`afterLabel\`/\`afterValue\`、\`deltaBadge\`、\`icon\` |
| \`canvas_flow_pipeline\`   | Canvas 2D / 240,000 ticks | 四节点矢量图标与流动光脉冲架构图，支持 \`title\` 与 \`nodes: [{ label, icon }]\`                                         |

## 模板运行时版本与一键刷新

每次通过 \`propose_scene_template\`、\`propose_storyboard_draft\` 或元素库物化到作品 \`scenes/*.ts\` 的模板源码，都会在首行写入机器可读标记 \`// @linetest-template <templateId>@<runtimeVersion>\` 并在候选 \`payload\` 中记录 \`templateId\`。当模板底座升级（如字幕净空、\`measureElements\` 或多阶段 0.3s dip 过渡改进）后，\`preflight_export\` 与 \`inspect_frames\` 会对版本落后的旧片段（含旧作品中无标记但可可靠识别的模板）给出温和提醒（非阻塞错误）。

收到「N 个模板可刷新」提醒时，直接调用 \`propose_refresh_scene_templates\` 即可把作品中所有可刷新的落后模板（保留原 \`props\` 与多阶段 \`stages\`）合并为**一张**待审修改卡（每个片段新增 take 并切换，旧 take 保留可切回），无需逐段手动重提；已定稿锁定、\`props\` 不再兼容当前 Schema 或无法可靠识别的片段会自动跳过并在返回结果中给出中文原因。

\`\`\`json
{
  "summary": "一键刷新旧版原理模板至当前运行时",
  "clipIds": ["scene-3", "scene-6"]
}
\`\`\`

省略 \`clipIds\` 即扫描全片；返修尚未接受的旧刷新卡时传入 \`supersedesCardId\` 即可取代旧卡。

## 特效与转场

用 \`propose_effect\` 提议单个特效/转场，联动多个命令时用 \`propose_timeline_edit\`。特效的 \`range\` 是相对宿主片段起点的整数 tick，\`region\` 是归一化区域。需要跟词或对象时加 \`anchor\` 或 \`targetElementId\`。

- \`zoom\` 带 \`scale\`，\`focus\` 带 \`dim\`。两者可用 \`enterFraction\` 与 \`exitFraction\` 指定进出比例（各 0–0.5），中段保持。\`zoom\` 的 \`easing\` 可选 \`smooth\`、\`snappy\`、\`linear\`。
- \`annotation\` 的 \`shape\` 可用 \`circle\`、\`underline\`、\`leader\`、\`highlighter\`、\`brace\`、\`stamp\`。引线、花括号、印章可带 1–32 字 \`label\`。缺省颜色沿用成片强调色，\`color\` 可传 #RRGGBB 或 #RRGGBBAA。
- \`privacy\` 用 \`blur\` 或 \`mask\` 遮盖敏感区域。 \`cursor\` 用 \`smoothing\` 与 \`showClicks\` 呈现点击轨迹。 \`gain\` 用 \`gainDb\` 及可选的 \`fadeInTicks\`、\`fadeOutTicks\` 控制音量。
- 转场用 \`fromClipId\`、\`toClipId\`、\`durationTicks\` 指定相邻片段与时长。选 \`cut\`、\`fade\`、\`push\`、\`slide\`、\`wipe\`、\`semantic_morph\`、\`zoom_dissolve\`、\`dip_black\`、\`dip_white\`。推进、滑入、擦除的 \`direction\` 可用 \`left\`、\`right\`、\`up\`、\`down\`；语义变形用同一 \`morphId\` 匹配两幕中的同一对象。
- 连续操作优先硬切，叠化用于时间流逝或柔和交接，章节切换才考虑过黑或过白。声画交错与微音效读 \`timing_audio\`，画面代码读 \`custom_scene\`。`,
  },
  custom_scene: {
    title: '自定义确定性画面',
    markdown: `# 自定义确定性画面

先查 \`inspect_clip\` 的采用候选，返修时用 \`read_custom_scene_source({ path })\` 读取对应源码。用 \`propose_custom_scene\` 提交 \`summary\`、\`takeId\`、\`label\`、安全 \`fileName\`、\`runtime\`、\`code\` 和 JSON \`props\`。替换镜头传 \`clipId\` 新建候选；新镜头按目标轨填 \`trackId\`、\`startTick\` 与 \`durationTicks\`。宿主负责沙箱校验及 \`scenes/.staging/\`；在待审卡验收新候选。

## 实拍口播的透明包装

关键词用 \`overlay_keyword_pop\`，\`keyword\` 限 1–18 字，\`kicker\` 为角标，\`badge\` 为短徽章，\`subtitle\` 限 1–24 字。\`placement\` 可选 \`top_left\`、\`top_right\`（默认）、\`top_center\` 或 \`lower_third\`。

侧边要点用 \`overlay_talking_callout\`，\`title\` 限 1–22 字，\`points\` 填 1–4 条，每条需有 \`label\`，可附 \`detail\` 和 \`highlight\`。\`placement\` 可选 \`left\`、\`right\`（默认）或 \`top_right\`。\`revealMode\` 默认为 \`stagger\`，同时出现用 \`all\`，按词揭示用 \`beats\`。用（词起点 − 卡片起点）除以卡片时长，得到各要点在 \`beats\` 中严格递增的 0–1 进度。

在 \`propose_scene_template\` 指定真实叠加轨 ID，需要随词移动时用 \`anchor\` 挂靠已采用的旁白词。卡片沿用成片强调色，也可传十六进制 \`accentColor\`。竖屏侧卡靠上排列，抽帧复核人像、手势和字幕位置。

## 旅行与生活 Vlog

- 开场片名用 \`overlay_vlog_title\`（4 秒）。\`title\` 限 18 字，可附 36 字以内的 \`subtitle\` 和 28 字以内的 \`meta\`。\`placement\` 默认为 \`center\`，也可选 \`top_left\` 或 \`bottom_left\`。
- 转场交代地点用 \`overlay_location_stamp\`（3.5 秒）。\`location\` 限 20 字，可附 16 字以内的 \`timeLabel\` 和 24 字以内的 \`caption\`。\`placement\` 默认为 \`top_left\`，也可选 \`top_right\` 或 \`bottom_left\`。
- 无旁白段落用 \`overlay_letterbox_caption\`（5 秒）。底部居中的 \`caption\` 限 32 字，右侧的 \`dateStamp\` 限 18 字，两者均可省略。单侧黑边高度 \`barHeightRatio\` 为 0.06–0.14，横屏默认 0.095、竖屏默认 0.065，16:9 素材设为约 0.12175 可得到 2.35:1 的中央画幅；不透明度 \`barOpacity\` 为 0.55–1，默认 0.92。

三套均可用 \`accentColor\`（\`#RGB\` 或 \`#RRGGBB\`）覆盖成片强调色。片名与邮戳避开两行字幕；宽银幕模板将短句和日期放在底部黑边内。

## 三种运行时

- \`svg\` 适合线条、排版和矢量 HUD。导出 \`evalFrame(ctx)\` 返回 SVG 片段或 \`{ svg, elements }\`；\`elements\` 的 \`box\` 以画布像素提供可检查元素范围。以 \`ctx.width\`、\`ctx.height\` 计算位置，插入文本前转义 XML 字符。帧进度可直接驱动属性，例如让 \`<rect>\` 的宽度取 \`ctx.width * 0.7 * ctx.progress\`。
- \`canvas2d\` 适合多层光晕、数据管线和密集线条。可选 \`setup(env)\` 固定数据，导出 \`renderFrame(ctx, state)\`，逐帧使用 \`ctx.ctx2d\` 和 \`ctx.clear()\` 重画。
- \`three\` 适合空间架构、材质和运镜。用注入的 \`env.THREE\`、\`env.addons\` 和 \`env.createComposer\` 在 \`setup(env)\` 初始化，在 \`renderFrame(ctx, state)\` 以绝对帧求出镜头与物件状态。无后处理时可用 \`ctx.render()\`。使用宿主管理的场景与 composer；自己持有的额外资源可通过 \`dispose(state)\` 释放。

## 纯帧、取材与安全区

- 用 \`frameIndex\`（全片）、\`localFrame\`（片段内）、\`progress\`（0–1）、\`totalFrames\` 和有理数 \`fps\`。Canvas 2D、Three.js 还可读 \`timeSec\`。用 \`ctx.motion.segment\`、\`ease\`、\`lerp\`、\`spring\` 或 \`project3D\` 推导运动；在 \`setup\` 用 \`env.rand\` 或固定种子固化点阵。任意帧应能乱序重复求值，避免逐帧累加位置、时间或随机种子。
- 禁用外部 \`import\` / \`require\`、\`Math.random\`、\`Date\`、\`performance\`、定时器、\`requestAnimationFrame\`、CSS 自动过渡、网络与 DOM。SVG 避免脚本、\`foreignObject\` 和事件属性。
- Canvas 2D、Three.js 需要媒体时，在 \`setup\` 按作品内已登记素材 ID 调 \`env.assets.loadImage\`、\`loadTexture\` 或 \`loadGltf\`；提交前核对授权、模型及纹理完整性。
- 需要架构或叙事图标时，直接复用内置 48 枚 24×24 线性矢量图标，无需手写复杂路径：SVG 画面用 \`ctx.icon(name, { x, y, size, color, strokeWidth, center: true })\`，Canvas 2D 用 \`ctx.drawIcon(name, x, y, size, { color, strokeWidth, center: true })\`（完整清单见 \`ctx.icons\`；常用名：\`cpu\`、\`gpu\`、\`memory\`、\`database\`、\`server\`、\`cloud\`、\`network\`、\`globe\`、\`code\`、\`terminal\`、\`git\`、\`layers\`、\`workflow\`、\`spark\`、\`brain\`、\`bot\`、\`bolt\`、\`rocket\`、\`shield\`、\`lock\`、\`key\`、\`search\`、\`chart\`、\`trending\`、\`clock\`、\`timer\`、\`gauge\`、\`play\`、\`mic\`、\`video\`、\`image\`、\`file\`、\`folder\`、\`check\`、\`alert\`、\`info\`、\`arrow_right\`、\`arrow_up\`、\`arrow_down\`、\`refresh\`、\`user\`、\`users\`、\`message\`、\`mail\`、\`star\`、\`target\`、\`flag\`、\`trophy\`）。
- 颜色取成片 \`theme\`；横屏与竖屏分别构图。给画面边缘留 8–10%，底部留 18%（竖屏至少 20%）给字幕。先抽起点、峰值和终点，再乱序复查有变化的帧；Canvas 2D、Three.js 的内部文字和物体位置必须实际看图。

以下为可直接提交的 JavaScript 场景文件。每套按 \`aspectRatio\` 对应的实际宽高布局。

## Canvas 2D：层次光晕与请求管线

适合把「进入 → 命中 → 返回」讲成一个有方向的过程。背景光给空间感，脉冲经过节点时才亮起。

\`\`\`js
export function setup(env) {
  const rng = env.motion.createRng('request-pipe');
  return {
    labels: ['入口', '缓存', '返回'],
    dots: Array.from({ length: 36 }, () => [rng.range(0.08, 0.92), rng.range(0.15, 0.75)]),
  };
}

export function renderFrame(ctx, state) {
  const { ctx2d: g, clear, width: w, height: h, progress, theme, motion } = ctx;
  const size = Math.min(w, h);
  const portrait = w < h;
  const start = portrait ? h * 0.29 : w * 0.2;
  const end = portrait ? h * 0.68 : w * 0.8;
  const at = (p) => {
    const axis = motion.lerp(start, end, p);
    return portrait ? [w * 0.43, axis] : [axis, h * 0.47];
  };
  const [midX, midY] = at(0.5);
  const [startX, startY] = at(0);
  const [endX, endY] = at(1);
  const sweep = motion.ease('smooth', motion.segment(progress, 0.1, 0.82));
  const [dotX, dotY] = at(sweep);
  clear(theme.background);
  g.save();
  const wash = g.createRadialGradient(midX, midY, 0, midX, midY, size * 0.5);
  wash.addColorStop(0, motion.withAlpha(theme.accent, 0.19));
  wash.addColorStop(1, motion.withAlpha(theme.accent, 0));
  g.fillStyle = wash;
  g.fillRect(0, 0, w, h);
  g.fillStyle = motion.withAlpha(theme.foreground, 0.23);
  for (const [x, y] of state.dots) g.fillRect(w * x, h * y, size * 0.002, size * 0.002);

  g.lineCap = 'round';
  g.lineWidth = size * 0.007;
  g.strokeStyle = motion.withAlpha(theme.accent, 0.24);
  g.beginPath();
  g.moveTo(startX, startY);
  g.lineTo(endX, endY);
  g.stroke();
  g.strokeStyle = theme.accent;
  g.beginPath();
  g.moveTo(startX, startY);
  g.lineTo(dotX, dotY);
  g.stroke();

  g.textAlign = portrait ? 'left' : 'center';
  g.textBaseline = 'middle';
  g.font = \`600 \${Math.round(size * 0.045)}px \${theme.fontFamily}\`;
  state.labels.forEach((label, i) => {
    const [x, y] = at(i / 2);
    g.fillStyle = sweep >= i / 2 ? theme.accent : theme.foreground;
    g.beginPath();
    g.arc(x, y, size * 0.011, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = theme.foreground;
    g.fillText(label, x + (portrait ? size * 0.05 : 0), y + (portrait ? 0 : size * 0.065));
  });

  g.shadowColor = theme.accent;
  g.shadowBlur = size * 0.035;
  g.fillStyle = theme.foreground;
  g.beginPath();
  g.arc(dotX, dotY, size * 0.006, 0, Math.PI * 2);
  g.fill();
  g.restore();
}
\`\`\`

## Canvas 2D：信息图卡片与曲线

画一条随进度揭示的曲线。用 \`props.values\` 传入已经归一化到 0–1 的真实样本；未传时默认样本只用于试镜。发布前给真实指标加单位、来源与时间范围。

\`\`\`js
export function setup({ props }) {
  const values = Array.isArray(props.values)
    ? props.values.filter((value) => typeof value === 'number' && Number.isFinite(value))
    : [];
  return { values: values.length > 1 ? values : [0.16, 0.32, 0.28, 0.61, 0.68, 0.87] };
}

export function renderFrame(ctx, state) {
  const { ctx2d: g, clear, width: w, height: h, progress, theme, motion } = ctx;
  const size = Math.min(w, h);
  const portrait = w < h;
  const left = w * (portrait ? 0.1 : 0.16);
  const right = w - left;
  const x0 = left + size * 0.06;
  const x1 = right - size * 0.06;
  const y0 = h * 0.42;
  const y1 = h * 0.66;
  const yAt = (value) => motion.lerp(y1, y0, motion.clamp(value, 0, 1));
  clear(theme.background);
  g.save();
  g.fillStyle = motion.withAlpha(theme.foreground, 0.06);
  g.strokeStyle = motion.withAlpha(theme.foreground, 0.18);
  g.lineWidth = size * 0.002;
  g.beginPath();
  g.roundRect(left, h * 0.22, right - left, h * 0.52, size * 0.028);
  g.fill();
  g.stroke();

  g.fillStyle = theme.foreground;
  g.font = \`700 \${Math.round(size * 0.055)}px \${theme.fontFamily}\`;
  g.textBaseline = 'middle';
  g.fillText('趋势变化', x0, h * 0.3);
  for (const ratio of [0, 0.25, 0.5, 0.75, 1]) {
    const y = yAt(ratio);
    g.beginPath();
    g.moveTo(x0, y);
    g.lineTo(x1, y);
    g.stroke();
  }

  const values = state.values;
  const last = values.length - 1;
  const step = motion.ease('easeInOutCubic', motion.segment(progress, 0.12, 0.84)) * last;
  const i = Math.floor(step);
  const x = motion.lerp(x0, x1, step / last);
  const y = motion.lerp(yAt(values[i]), yAt(values[Math.min(last, i + 1)]), step - i);
  g.strokeStyle = theme.accent;
  g.lineWidth = size * 0.006;
  g.lineJoin = 'round';
  g.beginPath();
  g.moveTo(x0, yAt(values[0]));
  for (let j = 1; j <= i; j += 1) g.lineTo(motion.lerp(x0, x1, j / last), yAt(values[j]));
  g.lineTo(x, y);
  g.stroke();
  g.fillStyle = theme.accent;
  g.beginPath();
  g.arc(x, y, size * 0.009, 0, Math.PI * 2);
  g.fill();
  g.restore();
}
\`\`\`

## Three.js：PBR 架构节点、推进运镜与 Bloom

三节点在横屏沿水平轴排列，竖屏改纵列。光沿连线推进，转场可用低强度 Bloom 点亮目标节点。解释标签来自单独字幕或叠加轨。

\`\`\`js
export function setup(env) {
  const { THREE, addons, scene, camera, theme, createComposer, width, height } = env;
  const portrait = width < height;
  const step = portrait ? 1.24 : 1.42;
  scene.background = new THREE.Color(theme.background);
  const key = new THREE.DirectionalLight(0xffffff, 2.5);
  key.position.set(3, 5, 4);
  const rim = new THREE.DirectionalLight(theme.accent, 2.0);
  rim.position.set(-3, -1, -3);
  scene.add(key, rim, new THREE.HemisphereLight(0xffffff, 0x36405a, 0.8));

  const geometry = new addons.RoundedBoxGeometry(0.78, 0.78, 0.68, 4, 0.14);
  const nodes = [-1, 0, 1].map((i) => {
    const material = new THREE.MeshStandardMaterial({
      color: theme.accent,
      emissive: theme.accent,
      emissiveIntensity: 0.16,
      metalness: 0.38,
      roughness: 0.3,
    });
    const node = new THREE.Mesh(geometry, material);
    node.position.set(portrait ? 0 : i * step, (portrait ? -i * step : 0) + 0.36, 0);
    scene.add(node);
    return node;
  });

  const [first, middle, last] = nodes;
  const points = [first, middle, last].map((node) => node.position.clone().setZ(-0.2));
  const edge = new THREE.BufferGeometry().setFromPoints(points);
  scene.add(new THREE.Line(edge, new THREE.LineBasicMaterial({ color: theme.accent })));
  const signal = new THREE.Mesh(
    new THREE.SphereGeometry(0.075, 16, 12),
    new THREE.MeshBasicMaterial({ color: theme.foreground }),
  );
  scene.add(signal);
  const composer = createComposer(scene, camera, {
    bloom: { strength: 0.38, radius: 0.32, threshold: 0.62 },
  });
  return { nodes, signal, composer };
}

export function renderFrame(ctx, state) {
  const { camera, width, height, progress, motion } = ctx;
  const portrait = width < height;
  const p = motion.ease('easeInOutCubic', motion.segment(progress, 0.12, 0.86));
  const [first, , last] = state.nodes;
  state.signal.position.lerpVectors(first.position, last.position, p);
  state.signal.position.z = 0.49;
  state.nodes.forEach((node, i) => {
    const focus = 1 - motion.clamp(Math.abs(p * 2 - i), 0, 1);
    node.material.emissiveIntensity = 0.16 + 0.62 * focus;
    node.rotation.set(0.16, motion.lerp(-0.22, 0.24, p), 0);
  });
  camera.position.set(
    motion.lerp(0.55, 0.04, p),
    motion.lerp(0.7, 0.2, p),
    motion.lerp(6.7, portrait ? 6.05 : 5.3, p),
  );
  camera.lookAt(0, portrait ? 0.08 : 0, 0);
  // 固定后处理时间步，确保重复抽取同一帧时效果一致。
  state.composer.render(0);
}
\`\`\``,
  },
  timing_audio: {
    title: '旁白节奏、配音与混音',
    markdown: `# 旁白节奏、配音与混音

## 先定一句话的节拍

单句建议 12–28 字、3–6 秒。短主谓，一句只说一个动作或因果。术语扎堆时拆句，关键数字后留 0.25–0.4 秒（15,000–24,000 ticks）气口。时间轴用整数 60,000 ticks/s，3 秒为 180,000 ticks，5 秒为 300,000 ticks。按绝对帧号与有理数 fps 换算，避免非整数帧率下的逐帧取整误差。

先从 \`get_work_outline\` 读 \`pronunciationDict\`，把容易误读的中英术语（如 Redis、P99、多音字）写成 \`{ id, term, reading, caseSensitive? }\`。用 \`propose_timeline_edit\` 的 \`set_pronunciation_dict\` 合并提交完整规则，保留已有条目。用真实试听确认读音，字幕仍保留术语原文。读 \`list_assets\` 的 \`speechProfiles\`、\`activeSpeechProfileId\` 和引擎状态，优先沿用当前已启用且已配置的档，确需更换才传 \`profileId\`。摘要为空时按引擎状态处理，服务凭据由创作者在工作台设置。

## 何时批配、何时重配

- 存在多条已采用旁白时，用 \`batch_synthesize_narration({ clipIds, syncVisualTrack: true, retimeStrategy: "ripple" })\`。优先列出本次要合成的片段 ID，核对 \`synthesizedClipIds\`、\`durationByClip\`、\`visualSynced\`、\`clampedMainClips\` 与 \`beatsNeedRealign\`，检查主画延展或收缩、下一幕切点、整幕叠加/点状音效/铺满底乐跟随和词锚。配音与必要的时间调整放同一张卡。若中途单句超时或失败而部分完成，已完成句子仍会生成修改卡，先向创作者说明已完成/失败句数及原因，待当前卡接受后再将失败片段与 \`remainingClipIds\` 合并传入 \`clipIds\` 续配（或对问题句改用 \`synthesize_narration\` 单独补配）。
- 只改一句时用 \`synthesize_narration({ clipId, text, retimeStrategy })\`，核对真实 \`durationTicks\` 与词锚，试听后再采用。若批量工具未接通，用它逐句补齐，按真实时长以 \`propose_timeline_edit\` 调整主画。
- \`ripple\` 在真实配音变长时顺延后续片段、变短时前移收拢多出空白（均保留原有句间停顿），搭配 \`syncVisualTrack: true\` 时主画、单主画/整幕叠加、点状音效同步延展或收缩，铺满全片的底乐与水印裁至新片尾（保留淡出时长与循环相位，其他局部音频不动）。被不透明原理模板完全遮挡的主画不受动画时长钳位、会正常收拢（记录于 \`occlusionRelaxedMainClipIds\`）；未遮挡主画受 0.5 秒或动画/转场/挂靠节点最小时长钳位时，多余时长保留为对应镜头尾停顿并同步回退后续旁白以维持全片声画对齐（绝不丢片段或漂移）。配音变短后的必查步骤：1）核对 \`clampedMainClips\` 与 \`unappliedSeconds\`，如确实需要进一步收紧，先缩短对应主画的原语动作/转场或换用模板再重配；2）核对 \`beatsNeedRealign\` 与 \`beatsNeedRealignDetails\`，宿主不会自动改写模板 \`props\`，应在配音卡采用后结合新 \`words\` 时间戳调 \`propose_scene_template({ clipId })\` 原位替换并重算 \`beats\`/\`stages\`；向创作者转述 \`clampedMainClips\` / \`beatsNeedRealign\` 时必须按 \`title\` 与 \`beatsNeedRealignDetails\` 点名片段标题与时间范围，不得只说「N 个片段」。硬性要求总长时用 \`compress_gaps\`（变长时优先吃掉句间空白、变短时不前移，空白留在句尾）。全程保留完整人声并尊重定稿锁（遇锁整组拦截）；停顿不足时精简台词重配，或申请更长镜头。为 \`secondaryText\` 写译文，试听后检查双语字幕的断句及遮挡。
- 静音版用 \`propose_silent_pacing({ cpm: 220 })\` 按每分钟阅读字数估算停留时间，公式或图表另留理解时间。工具未接通时按阅读结果提议调整片段时长。

## 一张音频包装卡

先确认旁白与画面切点。调用 \`propose_audio_package\` 时填写 \`summary\`，再按需要组合底乐 \`bgm\`、微音效 \`sfx\` 和闪避设置 \`audioMix\`。

\`\`\`json
{
  "summary": "铺设轻柔底乐并标记操作完成",
  "bgm": { "presetId": "minimal_focus", "loopToEnd": true, "gainDb": -16 },
  "sfx": [{ "sfxId": "check", "startTick": 180000, "gainDb": -12 }],
  "audioMix": { "duckingEnabled": true, "duckingGainDb": -12 }
}
\`\`\`

底乐和音效可分别选 \`trackId\`，\`startTick\` 是全片刻度。初听时将闪避深度放在 -10 ~ -14 dB，确保低音量下每个字仍能听清；听到音乐在句间反复冒头，优先降低底乐轨的基准增益。宿主拒绝包装工具时，可在工作台音频抽屉选预设素材，并用修改卡调整已入轨音频的混音或增益。

| 16 秒循环底乐      | 适配场景                         |
| ------------------ | -------------------------------- |
| \`cosmic_pad\`       | 系统全景、深空和空间纵深         |
| \`tech_pulse\`       | 技术流程、拆解和规律的操作       |
| \`minimal_focus\`    | 密集旁白、代码阅读或细节操作     |
| \`documentary_bass\` | 纪实、复盘或对比揭晓前的沉稳铺垫 |
| \`coastal_breeze\`   | 海边航拍、自驾或漫步，120 BPM    |
| \`sunset_lofi\`      | 海边日落、甜品或慢镜头，90 BPM   |
| \`ocean_ambience\`   | 海边空镜的潮汐环境声，无固定拍速 |

| 微音效   | 打点时机                   |
| -------- | -------------------------- |
| \`pop\`    | 单张证据卡、图标或贴纸出现 |
| \`whoosh\` | 大幅推拉或章节切换         |
| \`ding\`   | 答案或关键数字第一次揭晓   |
| \`check\`  | 采用、验证成功或状态完成   |
| \`type\`   | 一次关键代码步进或确认键   |
| \`swoosh\` | 荧光笔、下划线或花括号划入 |
| \`stamp\`  | 印章落下或最终断言         |
| \`chime\`  | 章节收束和片尾结论         |

每个信息节拍最多给一个显著音效，重复点击和连续文字步进留白。若提示音盖过人声，把瞬态挪进气口或把音效减弱。重播转场、句间与片尾，确认循环接缝听不出跳变。

## J-cut / L-cut

当下一幕音频能先交代动作时，用 J-cut 提前引入；需要上一句跨镜讲完时用 L-cut。转场的 \`fromClipId\`、\`toClipId\` 指向同一 \`voice\` 或 \`audio\` 轨上首尾相接、各自采用音频素材的两段。用 \`audioOffsetTicks: -12000\` 让后镜声音提前 0.2 秒，用 \`audioOffsetTicks: 18000\` 让前镜声音延后 0.3 秒。核对素材入点、尾部和时间轴余量；素材时长未知时只用已知取段内余量。零或省略沿用原切点，画面轨内嵌声流不参与此混音。成片排版复核查 \`layout_qa\`。`,
  },
  layout_qa: {
    title: '抽帧质检与返修',
    markdown: `# 抽帧质检与返修

## 先看图，再读检查项

1. 先用 \`inspect_storyboard\` 做动态总览：不传参数抽全片每幕代表帧，传 \`clipId\` 或 \`startSec\` / \`endSec\` 可把几秒内的连续运动拼成一张带时间码与 \`#帧号\` 角标的动态胶片大图（同时落盘到 \`.linetest/agent-preview/\`，传 \`saveOnly: true\` 可只写文件不占上下文）。若当前模型原生支持直接读取视频文件，也可调 \`render_preview_clip\` 快速生成 ≤30 秒轻量临时 MP4（含混音音轨）直接审看动效流畅度与音画同步。
2. 局部精查时用 \`get_work_outline\` 获取实际帧率和片段范围，对目标画幅调 \`inspect_frames({ frameIndices, aspectRatio })\`，帧号从 0 开始（30fps 下 3 秒是第 90 帧）。**多帧抽检优先一次 \`inspect_frames\` 传入多个帧号生成网格拼图（如一次传 4–8 帧），不要为了核对多幕或刷新后的多个片段逐帧反复调用**。重点补抽最长双语字幕帧、转场两端和录屏推近最大处；双画幅交付时分别传 \`"16:9"\`、\`"9:16"\`。
3. 验收待审卡时传 \`cardId\`，PNG、胶片大图与 \`issues\` 均来自该卡投影。若宿主拒绝待审抽帧，让创作者先用卡片「试看」并提供画面，或待其接受后再用 \`inspect_frames\` 自检。确认看的是目标版本，区分待审卡、已采用画面与已导出文件。
4. 查看返回图像，对照 \`issues\` 的 \`kind\`、\`elementIds\`、\`message\` 与可选 \`region\`。即使 \`issues\` 为空，也目检字幕净空、裁切、层级、留白与自定义画面。当前通道无法看图时，汇报只完成了结构检查，视觉验收仍待确认。

## 逐项修复

| PNG 或 \`issues\` 中的线索            | 修复动作                                                                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 主体、图表底轴或录屏按钮被字幕遮挡  | 用 \`set_transform\` 把目标层上移，或在自定义代码重排；横屏留底部 18%，竖屏至少留 20%。双语版同时检查两行 |
| \`text_truncated\`，标题或代码行截断  | 用 \`update_primitive\` 缩短单行文字、代码拆步、表格拆列；字幕改段时同步核对词锚                          |
| \`overlap\`，标签与主体重叠           | 用元素 ID 定位，缩短标签或移动叠加片段；每帧最多 3–4 组元素                                             |
| \`outside_safe_area\`，裁切或画出边缘 | 保留四周 8–10% 边距；代码用相对宽高摆放；录屏改用 \`contain\` 或 \`blur_background\` 并重选焦点             |
| \`font_too_small\`，手机上不可读      | 减少同屏列数和标题字数，优先给主角大字与完整位置；用 \`set_transform\` 给 \`9:16\` 独立覆盖                 |
| 主体太小、空白失衡或画面过密        | 空时放大主体并合并弱标签；密时拆成先总览后分步揭示，用一次视觉动作交接                                  |

先 \`inspect_clip\` 定位候选和锁；代码返修再读 \`read_custom_scene_source\`。若问题出在尚未接受的待审修改卡上，重提修正版时务必传入 \`supersedesCardId\` 替换旧卡，不要让创作者手动拒绝；整张卡作废不再需要时调用 \`withdraw_change_card({ cardId, reason })\` 主动撤回。重复抽原问题帧和前后衔接，必要时加抽动作中段。修完调 \`preflight_export({ aspectRatios })\`，处理所有 \`severity: "error"\` 阻断项并报告授权警告。按需通过 \`export_subtitles\` 或 \`export_video\` 交付至作品 \`exports/\`，只汇报实际输出。`,
  },
  capture_packaging: {
    title: '录屏演示剪辑与包装',
    markdown: `# 录屏演示剪辑与包装

## 先剪出一条看得懂的操作线

1. 用 \`get_work_outline\` 定位录屏，调 \`inspect_clip({ clipId })\` 读采用候选、取段和点击 \`clicks\`。点击以原片首帧为零点，\`x/y\` 为画面内 0–1 坐标。空闲区间 \`idleSpans\` 由录屏旁车保存，\`inspect_clip\` 的公开返回只提供 \`clip\` 和 \`clicks\`。没点击的区间也可能是观众需要看的加载状态或计算结果。
2. 调 \`propose_trim_capture_idles({ clipId })\` 用录制事件粗剪等待并保留原片，核对 \`trimmedSpanCount\` 和修改卡投影。工具未接通时，可让创作者选中录屏后使用工作台剪等待入口，或在有已确认切点时通过 \`propose_timeline_edit\` 非破坏性拆剪。保留操作前的预备、反馈首次出现、结果稳定以及足够读字的停顿。
3. 粗剪采用后重新读大纲和片段，按新 ID 与素材取段找点击位置。正常速度正放时，特效的片段内时间是原片点击 tick 减 \`sourceRange.startTick\`；有倍速、倒放等映射时按采用候选换算，逐帧确认。保留少数决定流程走向的点击，普通重复移动不打点。

## 关键点击的三段式推近

用 \`propose_effect\` 提交 \`zoom\`，或用 \`propose_timeline_edit\` 把同一个点击的推近和标注放进一张卡。以下为一个片段内约 1.1 秒的推近示例。把范围中心放到已核对的焦点，推近倍率以按钮与反馈结果能同屏为准。

\`\`\`json
{
  "summary": "推近录屏的运行按钮",
  "edit": {
    "kind": "effect",
    "clipId": "capture-01",
    "effect": {
      "id": "zoom-run",
      "kind": "zoom",
      "range": { "startTick": 90000, "endTick": 156000 },
      "region": { "x": 0.54, "y": 0.24, "width": 0.32, "height": 0.3 },
      "scale": 1.45,
      "enterFraction": 0.22,
      "exitFraction": 0.2,
      "easing": "smooth"
    }
  }
}
\`\`\`

点击前开始推近，中段让观众读结果，下一次操作前回到全景。 \`annotation\` 选圈注 \`circle\` 指明按钮，\`highlighter\` 覆在结果文字下，\`leader\` 引线只写短标签。有隐私内容时用 \`privacy\` 并检查全部经过帧。若素材缩放或取段改变，复看开始、推近峰值和退场时的标注位置。

## 包装成一段讲解

先用 1–3 秒结果画面交代这段操作能解决什么，再进入平视全景指路。口播说操作意图，镜头显示手段和结果。单句用 \`synthesize_narration\`，多句用 \`batch_synthesize_narration\`，核对点击、字幕与话音。轻柔底乐可用 \`propose_audio_package\` 选择 \`minimal_focus\`，仅在状态完成处用轻微 \`check\`。交付前用 \`inspect_frames\` 核对推近、标注和字幕，在预览中连播切点确认没有剪掉因果。`,
  },
  portrait_short: {
    title: '9:16 竖屏短片',
    markdown: `# 9:16 竖屏短片

## 上标题、中主体、底部字幕

按 1080×1920 满格构图。四周留 8–10%，顶部放一句能读完的标题；中部放一个主体及其必要标签；**底部 20% 留给字幕**，避免在这里放图表刻度、点击控件或结论数字。平台控件占位按目标渠道再复核，靠右的关键信息也向内收。宽表拆成卡片纵列，代码只留本次解释的行，横向链路分步改成纵向。

前 3 秒给可见结果，比如第一帧显示缓存前后的两组延迟，第二拍高亮变化最大的数字，再开始讲原因。用 \`subtitleStyle: "cinema"\` 加 \`**关键词**\`，通过缩短台词和断行留出大字号空间；双语副行 \`secondaryText\` 缩短到能在手机上读完。无声观看版用 \`propose_silent_pacing\` 给关键词和证据留出阅读时间。

## 改造既有横屏素材

1. 先看横屏关键帧，标记主体、有效画面边界和字幕占用，再调用 \`propose_portrait_reflow({ clipIds, defaultFit: "blur_background" })\`。全片重排可省略 \`clipIds\`。用 \`warningCount\` 安排复查，先过宽表、代码和录屏按钮。
2. 素材要保留全宽时用 \`blur_background\`，用同一素材的模糊层填底，前景保留整幅；内容本身铺满且可裁剪才用 \`cover\`，需清楚看边界时考虑 \`contain\`。前景软件窗口字太小时裁出正在演示的区域，特效进出前交代全局方位。
3. 工具未接通时，在工作台切换竖屏并使用显式的 \`set_transform\` 修改卡。为目标片段传 \`aspectRatio: "9:16"\` 和完整 \`transform\`，保留横屏基础布局。自定义画面需重新安排内部元素时，在代码中用宽高分支设置布局。
4. 用 \`inspect_frames({ aspectRatio: "9:16", frameIndices, cardId })\` 看钩子帧、字幕最长帧、画面裁切最紧和每次转场。按 \`layout_qa\` 处理宿主无法抽待审卡的情况，采用后再抽检。检查字幕高度、按钮边缘和关键数字，并以 \`preflight_export({ aspectRatios: ["9:16"] })\` 做交付预检。`,
  },
};

/** 返回指定主题的制作规范，由内置 get_editing_guide 工具按需提供给导演。 */
export function getEditingGuide(topic: EditingGuideTopic) {
  const section = GUIDE_SECTIONS[topic];
  return { topic, title: section.title, markdown: section.markdown.trim() };
}
