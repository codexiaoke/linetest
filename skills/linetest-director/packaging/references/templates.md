# 配方、风格包与画件

## 选用和投放

- 用户指定的模板直接用 `inspect_template` 查 `kind` 和 `id`。自主选时先用 `search_templates`，如 `{"kind":"blueprint","genre":"product_demo","aspectRatio":"9:16"}`。可加 `query`、`source`，默认返回前 5 项，最多 12 项。优先考虑 `userPriority: true` 的个人模板。
- 读配方（`blueprint`）的 `beats`、`directorNotes` 和推荐画件，用户已选风格优先于 `defaultStyleKitId`。逐项查风格包（`style_kit`）和画件（`component`）。速查只帮助筛选，可用性、画幅和参数以目录详情为准，找不到用户指定项要如实说明。
- `apply_style_kit` 传 `styleKitId`，默认更新主题和人声闪避。保留原混音传 `applyAudioMix: false`，要替换已有转场才传 `applyTransitions: true`。不会自动铺音乐或重排镜头。同一方案的修改卡用相同 `plan` 标题，遇到 `blocked_by_lock` 停下说明冲突。
- 按画件的 `propsFields` 和 `defaultProps` 传 `props`，用 `propose_scene` 指定 `kind: template` 和 `templateId`。插入传 `startTick` 或 `anchor`，可指定 `trackId`。原位换画件只传 `clipId` 定位。

## 风格包速查

- `style_deep_space` 深空流光，用冷光突出原理链路和关键数据。
- `style_warm_editorial` 暖白编辑，适合口播、新闻解读和长引文。
- `style_warm_film` 温暖胶片，旅行实拍保留环境声和慢节奏。
- `style_engineering_blueprint` 工程蓝图，网格辅助架构拆解和推演。
- `style_swiss_minimal` 极简瑞士白，留白突出发布会参数和评测对比。
- `style_neon_pulse` 高燃暗黑霓虹，适合快剪和重音大字。

## HTML 画件速查

| 默认轨道 | 画件                          | 适用场景                   |
| -------- | ----------------------------- | -------------------------- |
| 主画     | `html_kinetic_headline`       | 开场标题逐拍推进           |
| 主画     | `html_bento_showcase`         | 多格并排展示产品亮点       |
| 主画     | `html_keynote_stat_hero`      | 放大关键数字与前后反差     |
| 主画     | `html_app_walkthrough_frame`  | 软件操作指引和易错项       |
| 主画     | `html_principle_architecture` | 沿请求路径拆解架构         |
| 主画     | `html_quote_spotlight`        | 单独展示引文与署名         |
| 主画     | `html_outro_cta_card`         | 收束结论和下一步行动       |
| 叠加     | `html_talking_editorial_card` | 人物旁列出口播提要         |
| 叠加     | `html_talking_punch_banner`   | 在重音处短暂打出横幅       |
| 叠加     | `html_talking_tech_hud`       | 讲解者身侧逐行标注指标     |
| 叠加     | `html_vlog_film_diary`        | 旅行镜头边缘写下日期和随笔 |
| 叠加     | `html_vlog_dv_finder`         | 手持实拍加复古取景框       |

## 实拍透明包装模板

关键词用 `overlay_keyword_pop`，`keyword` 限 1–18 字，`kicker` 为角标，`badge` 为短徽章，`subtitle` 限 1–24 字。`placement` 可选 `top_left`、`top_right`（默认）、`top_center` 或 `lower_third`。

侧边要点用 `overlay_talking_callout`，`title` 限 1–22 字，`points` 填 1–4 条，每条需有 `label`，可附 `detail` 和 `highlight`。`placement` 可选 `left`、`right`（默认）或 `top_right`。`revealMode` 默认为 `stagger`，同时出现用 `all`，按词揭示用 `beats`。用（词起点 − 卡片起点）除以卡片时长，得到各要点在 `beats` 中严格递增的 0–1 进度。

用 `propose_scene`（`kind: template`）指定真实叠加轨 ID，需要随词移动时用 `anchor` 挂靠已采用的旁白词。卡片沿用成片强调色，也可传十六进制 `accentColor`。竖屏侧卡靠上排列，抽帧复核人像、手势和字幕位置。

### 旅行与生活 Vlog

- 开场片名用 `overlay_vlog_title`（4 秒）。`title` 限 18 字，可附 36 字以内的 `subtitle` 和 28 字以内的 `meta`。`placement` 默认 `center`，也可选 `top_left` 或 `bottom_left`。
- 换地点用 `overlay_location_stamp`（3.5 秒）。`location` 限 20 字，可附 16 字以内的 `timeLabel` 和 24 字以内的 `caption`。`placement` 默认 `top_left`，也可选 `top_right` 或 `bottom_left`。
- 纯音乐段落用 `overlay_letterbox_caption`（5 秒）加上下黑边。底部居中的 `caption` 限 32 字，右侧 `dateStamp` 限 18 字，左侧胶片角标 `filmStock` 限 24 字（如 `KODAK 5207 · 24FPS`）。三项均可省略，默认只显示黑边。单侧黑边高度 `barHeightRatio` 为 0.06–0.14（横屏默认 0.095、竖屏默认 0.065；16:9 素材设为约 0.12175 可得到 2.35:1 的中央画幅），不透明度 `barOpacity` 为 0.55–1，默认 0.92。
- 拍摄现场感用 `overlay_camera_rec`（4 秒）。可填机型 `cameraLabel`（最多 24 字）与曝光参数 `meta`（最多 32 字）。`timecodeOffsetSec` 从非负秒数起算，默认 0。中间默认留空，需要十字准星时传 `showCrosshair: true`。
- 旅行随笔用 `overlay_polaroid_note`（3.5 秒）。`title` 限 16 字，可附 28 字以内的 `note` 和 16 字以内的 `date`。胶带便签默认贴在右上，也可用 `placement` 选 `top_left`、`bottom_left` 或 `bottom_right`。`tiltDegrees` 取 −6 至 6 度，默认顺时针 2.4 度。
- 换章节用 `overlay_chapter_card`（3 秒）。填章节号 `chapter` 和标题 `title`（各限 16 字），可附 `subtitle`（最多 32 字）。`placement` 默认 `center`，人物居中时可用 `bottom_left`。

六套都可以用 `accentColor`（`#RGB` 或 `#RRGGBB`）覆盖成片强调色。顶部包装从画高 13.5% 处向下排，角落便签和章节标题避开两行字幕。宽银幕模板的文字位于下黑边，有旁白时抽帧检查下边带。用 `propose_auto_edit`（`kind: vlog_montage`）做整片踩点剪辑时，片名、地点、黑边可以分别通过 `openingTitle`、`locationStamp`、`letterbox` 参数加入。

### 新闻与资讯

- 栏目角标用 `overlay_news_bug`（默认 10 秒，整段常驻时把时长设成和片段一样长）。`title` 限 8 字；`live: true` 显示直播红点；可加 12 字以内的 `timeLabel`。`placement` 为 `top_left`（默认）或 `top_right`。
- 滚动快讯用 `overlay_news_ticker`（默认 12 秒），在字幕上方滚动。`items` 填 1–6 条，每条限 40 字；左侧固定标签 `label` 限 6 字，默认“快讯”；`speed` 是滚动速度，默认 120，嫌快就调到 80 左右。
- 引语卡用 `overlay_quote_card`（6 秒）。`quote` 限 60 字（最多三行），`author` 限 16 字，可加 24 字以内的 `source` 写身份或出处。`placement` 为 `left`、`right` 或 `lower_third`（默认）。引语必须和原话一致，见 `news` 技能。

### 产品介绍

- 指向部件用 `overlay_part_callout`（4 秒）。`x`、`y` 是部件在画面里的位置（0–1），可以取 `inspect_asset` 构图里主体框的中心或你抽帧看到的位置；`title` 限 10 字，`detail` 限 20 字。标签会自动选在远离画面边缘的一侧。
- 参数卡用 `overlay_spec_card`（5 秒）。`title` 限 12 字；`rows` 填 2–4 行 `{ name, value, unit }`，`name` 限 10 字、`value` 是数字、`unit` 限 6 字；`countUp: true` 让数字从 0 滚到目标值。`placement` 为 `left`、`right`（默认）或 `top_right`。
- 价格用 `overlay_price_tag`（4 秒）。`price` 是数字（最多两位小数），`currency` 默认 `¥`；可加划线原价 `originalPrice` 和 12 字以内的促销语 `promo`。`placement` 为 `bottom_right`（默认）、`top_right` 或 `center`。

以上六个都可以用 `accentColor` 覆盖强调色。价格、参数值、人名、栏目名在片中出现多次时，用作品数据绑定（`{"$var":"<id>"}`），见 `timeline-basics` 技能的 `commands.md`“一处改，处处改”。

### 自动选位

带 `placement` 的实拍包装，不写 `placement` 时宿主会按镜头构图自动挑一个不挡人脸、主体和画面原有文字的位置，修改卡说明末尾会写“（已避开人物）”。结果里 `placements` 列出每个包装最终的位置和 `mode`：`auto` 自动选的，`explicit` 你指定的，`default` 没有构图数据、用了默认位置。你指定的位置挡住了人或文字时，`warnings` 会提示，照实告诉用户或改用自动选位。每个包装整段用同一个位置；所有位置都会挡到时选挡得最少的，仍会带提醒。

## 素材容器：样机、分屏、画中画

把已经在时间轴上的素材放进代码画出的容器。容器是叠加轨上的模板，屏幕或小窗位置是透明洞口；宿主在同一张卡里给素材片段设好横竖屏两个画幅的位置，素材的裁切、原声、调色都不变。

用 `propose_scene`（`kind: template`），在 `media` 里按顺序列出素材片段：

```json
{
  "kind": "template",
  "summary": "左右分屏对比调色前后",
  "templateId": "overlay_split_screen",
  "media": [{ "clipId": "before" }, { "clipId": "after" }],
  "props": { "firstLabel": "调色前", "secondLabel": "调色后" }
}
```

| 模板                         | 用途                   | `media`                              | 参数                                                                                                                            |
| ---------------------------- | ---------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `overlay_phone_mockup`       | 手机 App、竖屏录屏     | 1 个（手机屏幕）                     | `rounded` 圆角屏幕，默认开；`notch` 刘海，默认开                                                                                |
| `overlay_laptop_mockup`      | 网页、电脑软件录屏     | 1 个（笔记本屏幕）                   | 无                                                                                                                              |
| `overlay_split_screen`       | 前后对比、两种方案对照 | 2 个（第一个在左或上）               | `direction`：`horizontal` 左右、`vertical` 上下，竖屏默认上下；`firstLabel`、`secondLabel` 各限 16 字；`divider` 分隔线，默认开 |
| `overlay_picture_in_picture` | 讲解人小窗、细节特写   | 2 个（第一个全屏主画面，第二个小窗） | `placement`：`top_right`（默认）、`top_left`、`bottom_left`、`bottom_right`                                                     |

- 容器默认覆盖这些素材片段共同出现的时间段。素材片段要在时间上重叠；画中画的小窗素材所在轨道必须在主画面上方，顺序不对宿主会拒绝。
- 不传 `media` 只放一个空容器（默认 5 秒），一般用不到。
- 有定稿锁的素材片段不能放进容器。
- 竖屏下笔记本样机较宽，可能压到平台按钮区，宿主会给排版告警；竖屏内容优先用手机样机。
- 放完用 `preview` 抽帧，确认画面主体没被屏幕边框切掉。需要调整素材在洞口里的取景时，改素材的取段，不要改 `set_transform`。

## 参数化原理模板（讲原理优先选用）

讲解算法流程、逐词推演或数学公式时，**优先使用 `propose_scene`（`kind: template`）的原理模板（`category: "principle"`）**，只需填写结构化 `props` 即可自动获得大字号层级、明暗主题适配、横竖屏自适应与由字幕实际 2 行排版推导的底部净空保护（含 `measureElements` 内容框上报）；**只有内置原理模板和 14 类原语都无法覆盖的独有机制时，才改用 `propose_custom_scene` 手写代码**。原理模板的 `props` 会按注册表严格校验，缺字段或类型不合法时宿主会返回字段级中文报错供即时修正。

`propose_scene`（`kind: template`）支持两种投放目标（互斥）：

- **原位替换已有片段**：传 `clipId`、`templateId`、`props`（主画面轨或叠加轨均可，可选 `takeId` / `takeLabel`；不能同时传 `startTick`、`trackId`、`clipTitle`、`durationTicks`）。宿主会在该片段上新增模板 take 并切换为当前 take，时间范围与原 take 完整保留，被定稿锁锁住时直接拒绝。**替换已有手写画面时务必直接传 `clipId`，不要再绕 `inspect_clip` 读源码再 `propose_custom_scene`**。
- **插入新片段**：传 `startTick`（可选 `trackId`、`clipTitle`、`durationTicks`）。`trackId` 缺省为首个主画面轨（须选空位），也可指向 `overlay` 叠加轨直接叠放。

用 `propose_scene`（`kind: template`）原位替换已有片段示例：

```json
{
  "kind": "template",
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
```

所有原理模板共用两项通用时间轴能力：

- **节拍数组 `beats: number[]`**（单位为秒，相对片段起点，单调不减）：若已生成旁白词级时间戳，按公式 `(词的 startTick - 片段 startTick) / 60000` 换算每一步揭示时刻（例如片段起于 `120000` tick，关键词起于 `210000` tick，则对应节拍为 `(210000 - 120000) / 60000 = 1.5` 秒）；未提供 `beats` 时，模板按片段总时长自动均分各步骤揭示时刻。
- **多状态推进 `stages`**（20–50 秒长镜头让同一图表连续推进多个状态，无需手写分段器）：直接传 `props: { stages: [{ at, props }, ...] }`（最多 8 个阶段，`at` 为相对片段起点的切换秒数且严格递增、首项可为 `0`；每个阶段的 `props` 须为该模板的完整合法参数，`beats` 自动以该阶段起点为零点计算；相邻阶段自动执行 0.3 秒先淡出旧阶段再淡入新阶段的确定性 dip 过渡，背景底板保持不动且任意时刻绝不出现双阶段文字叠影）。

| `templateId`                     | 运行时 / 默认长度         | 用途与核心 `props`                                                                                                                                                                                                                          |
| -------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `principle_token_stream`         | Canvas 2D / 360,000 ticks | Token 序列逐格生成与并行验收流水线，必填 `title`、`producer`、`tokens`（1–12 项），可选 `context`、`verifier`、`beats`                                                                                                                      |
| `principle_formula_stage`        | Canvas 2D / 300,000 ticks | 大字号公式逐项推演舞台（支持 `x^2`、`x_i`、`α^{k+1}` 上下标），必填 `title`、`terms`（1–8 项），可选 `lhs`、`result`、`beats`                                                                                                               |
| `principle_matrix_grid`          | Canvas 2D / 360,000 ticks | 正方格矩阵与掩码网格（因果掩码、KV 分块、稀疏权重），必填 `title`、`rows`/`cols`（各 1–12 项）、`cells`（二维数组或行简写），可选 `rowLabel`/`colLabel`、`regions`、`steps`、`legend`、`beats`                                              |
| `principle_distribution_compare` | Canvas 2D / 360,000 ticks | 概率分布对比与正残差重采样（公式符号默认由 `series` 标签自动推导，如 `p`/`q`），必填 `title`、`categories`（2–8 项）、`series`（1–2 条，和≈1±0.02），可选 `mode`、`residual`（支持 `formulaLabel`/`footerNote` 覆盖）、`highlight`、`beats` |
| `principle_param_sweep`          | Canvas 2D / 360,000 ticks | 参数扫描多曲线动画（仅点列不求值），必填 `title`、`xAxis`、`yAxis`、`series`（1–3 条×2–40 点），可选 `marker`（支持 `syncWithCurve: true` 曲线随游标同步生长）、`formula`（侧栏静态上下标公式块）、`annotations`、`beats`                   |
| `principle_timeline_bars`        | Canvas 2D / 360,000 ticks | 多泳道时间线与同比例尺甘特对比，必填 `title`、`lanes`（1–6 条），可选 `timeAxis`、`compare`、`cursor`、`stepMode`（`lane`/`segment` 逐段揭示）、`elapsedHud`（累计计时 HUD）、`annotations`、`summary`、`beats`                             |

用 `propose_scene`（`kind: template`）插入 Token 序列流水线示例（`beats` 前 5 项对应 5 个 token 吐出，后 2 项对应验收扫描与汇总）：

```json
{
  "kind": "template",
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
```

用 `propose_scene`（`kind: template`）插入公式推演舞台示例（`beats` 依次对应标题、`lhs`、每个 `terms` 项与 `result`）：

```json
{
  "kind": "template",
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
```

用 `propose_scene`（`kind: template`）插入矩阵与掩码网格示例（`steps: "region"` 时 `beats` 依次聚焦每个 `regions` 分区）：

```json
{
  "kind": "template",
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
```

用 `propose_scene`（`kind: template`）插入分布对比与正残差重采样示例（`beats` 依次对应两条分布展开、高光类别注释、差值 `a − b` 与归一化 `norm(max(0, a − b))`）：

```json
{
  "kind": "template",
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
```

用 `propose_scene`（`kind: template`）插入参数扫描曲线示例（`beats` 依次对应坐标轴、曲线 1、曲线 2、游标扫动、区间带与点标注）：

```json
{
  "kind": "template",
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
```

用 `propose_scene`（`kind: template`）插入时间线/甘特条对比示例（`beats` 依次对应基准组、对比组、共享时间游标、时间点标注与加速比结论）：

```json
{
  "kind": "template",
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
```

用 `propose_scene`（`kind: template`）插入多阶段 `stages` 示例（同一张分布图在 24 秒内依次推进「接受阴 → 高估晴 50% 接受 → 被拒后正残差归一化补给阴」，各阶段 `beats` 自动从该阶段 `at` 零点计起）：

```json
{
  "kind": "template",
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
```

## 七套内置舞台

用 `propose_scene`（`kind: template`）在主画面轨空位或叠加轨插入舞台模板（传 `startTick`，可选 `trackId`、`durationTicks`），或传 `clipId` 原位替换已有片段，支持通过 `props` 自定义标题、指标与图标；也可直接经 `propose_auto_edit`（`kind: storyboard_draft`） 批量排布多幕模板。

| `templateId`             | 运行时 / 默认长度         | 用途与常用自定义 `props`                                                                                             |
| ------------------------ | ------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `three_hero_stage`       | Three.js / 300,000 ticks  | 金属几何体、光环、粒子与 Bloom，突出核心物件                                                                         |
| `canvas_blueprint_orbit` | Canvas 2D / 240,000 ticks | 工程网格、线框投影和坐标 HUD，支持 `title`、`subtitle`                                                               |
| `canvas_corkboard_stage` | Canvas 2D / 240,000 ticks | 软木板与木天平，讲取舍对照，支持 `title`、`leftLabel`、`rightLabel`、`tilt`                                          |
| `canvas_wish_pond_stage` | Canvas 2D / 240,000 ticks | 星夜许愿池与图标架，适合故事开场，支持 `badge`、`title`、`subtitle`                                                  |
| `canvas_chapter_title`   | Canvas 2D / 180,000 ticks | 矢量图标徽章与弹性章节片头，支持 `eyebrow`、`title`、`subtitle`、`icon`                                              |
| `canvas_metric_hero`     | Canvas 2D / 240,000 ticks | 前后同尺度核心指标反差卡，支持 `title`、`beforeLabel`/`beforeValue`、`afterLabel`/`afterValue`、`deltaBadge`、`icon` |
| `canvas_flow_pipeline`   | Canvas 2D / 240,000 ticks | 四节点矢量图标与流动光脉冲架构图，支持 `title` 与 `nodes: [{ label, icon }]`                                         |

## 旧版内置模板的运行时版本与一键刷新

以下刷新规则只适用于原有 31 套内置模板。

每次通过 `propose_scene`（`kind: template`）、`propose_auto_edit`（`kind: storyboard_draft`） 或元素库物化到作品 `scenes/*.ts` 的模板源码，都会在首行写入机器可读标记 `// @linetest-template <templateId>@<runtimeVersion>` 并在候选 `payload` 中记录 `templateId`。当模板底座升级（如字幕净空、`measureElements` 或多阶段 0.3s dip 过渡改进）后，导出预检与 `preview`（`mode: frames`） 会对版本落后的旧片段（含旧作品中无标记但可可靠识别的模板）给出温和提醒（非阻塞错误）。

收到「N 个模板可刷新」提醒时，直接调用 `propose_scene`（`kind: refresh_templates`） 即可把作品中所有可刷新的落后模板（保留原 `props` 与多阶段 `stages`）合并为**一张**待审修改卡（每个片段新增 take 并切换，旧 take 保留可切回），无需逐段手动重提；已定稿锁定、`props` 不再兼容当前 Schema 或无法可靠识别的片段会自动跳过并在返回结果中给出中文原因。

```json
{
  "kind": "refresh_templates",
  "summary": "一键刷新旧版原理模板至当前运行时",
  "clipIds": ["scene-3", "scene-6"]
}
```

省略 `clipIds` 即扫描全片；返修尚未接受的旧刷新卡时传入 `supersedesCardId` 即可取代旧卡。
