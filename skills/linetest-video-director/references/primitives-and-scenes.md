# 视觉原语、舞台、动作与特效速查

## 一、14 类内置视觉原语（`PrimitiveObject`）

已有片段用 `propose_primitive_scene({ summary, clipId, takeId, label, scene })`。其中 `scene` 形如 `{ kind: "primitive_scene", objects: [...], actions: [...] }`。骨架中的新片段可经 `propose_timeline_edit` 把同一结构放入候选。

所有原语均拥有公共字段：`id`（必填，场景内唯一）、`label`（可选标题）、`morphId`（可选，供相邻片段 `semantic_morph` 对应）。

1. **`code_stepper`（代码步进）**

   ```json
   {
     "id": "code-cache",
     "kind": "code_stepper",
     "label": "缓存读穿透逻辑",
     "language": "ts",
     "steps": [
       "const hit = await redis.get(key);\nif (hit) return hit;",
       "const hit = await redis.get(key);\nif (hit) return hit;\nconst row = await db.query(sql);\nawait redis.set(key, row, { ex: 60 });\nreturn row;"
     ]
   }
   ```
   - 配合 `step` 动作按时刻推进代码步骤；每步建议不超过 10 行、单行不超过 58 字符，避免小字号或截断。

2. **`terminal_box`（终端输出框）**

   ```json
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
   ```
   - 配合 `step` / `highlight` 逐行展示与高亮关键指标；行数建议 3–7 行。

3. **`diagram_graph`（架构/关系图）**

   ```json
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
   ```
   - 约束：`edges` 的 `from` 和 `to` 必须全部存在于 `nodes` 中；节点建议 3–6 个，标签简洁（<= 10 字）。

4. **`queue_track`（队列/流水线）**

   ```json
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
   ```
   - 配合 `enqueue` / `highlight` 呈现入队与处理。

5. **`matrix_grid`（矩阵/指标对比表）**

   ```json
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
   ```
   - 建议最多 4 列 × 5 行，单元格短小精炼。

6. **`callout_card`（重点说明卡）**

   ```json
   {
     "id": "note-key",
     "kind": "callout_card",
     "title": "核心结论",
     "body": "95% 缓存命中率即可把平均响应延迟压低近 5 倍。"
   }
   ```
   - 适合放在 `overlay` 叠加轨或单幕结尾做信息锚定。

7. **`math_formula`（数学公式）**

   ```json
   {
     "id": "formula-avg",
     "kind": "math_formula",
     "label": "平均延迟期望",
     "latex": "E(T) = 0.95 \\times 3 + 0.05 \\times 18 = 3.75\\text{ ms}"
   }
   ```

8. `data_chart` 以 `chartType` 选择横向柱图 `bar`、折线 `line`、散点 `scatter` 或点阵 `waffle`。必填 `title` 和非空 `items`，可填 `unit`。每项含唯一 `id`、`label`、数值 `value`，可填数值 `secondaryValue`、文字 `badge`、布尔 `highlight`。用 `compare` 对齐两组数值的讲解节拍。
9. `quote_card` 填写 `source` 和引文 `quote`，可填 `author`、`badge`。关键词数组 `highlights` 默认为空，宜选引文原词，在旁白读到时安排 `highlight`。
10. `compare_table` 的 `columns` 至少含两个列名，`rows` 至少一行。每行含唯一 `id` 和至少两个字符串或数值组成的 `cells`，可填布尔 `highlight`。可填 `title` 和从零开始的非负整数 `highlightColumn`。按列对齐单元格，在讲到差异时安排 `compare`。
11. `metric_hud` 填写 `title` 和非空 `metrics`。`layout` 可选大数字 `counter`（默认）、指标并列 `kpi_row`、里程碑 `timeline`。每项含唯一 `id`、`label`、数字或字符串 `value`，可填数字 `fromValue`、文字 `unit`、布尔 `accent`。数字变化配 `count`，逐项讲解配 `step`。
12. `pip_frame` 的 `style` 可选圆框 `circle`、圆角框 `rounded`（默认）、浏览器框 `browser_window`、设备卡 `device_card`。可填 `title`、`subtitle`、`speaker`、`badge`。画中画素材另放媒体片段，在讲者接话或演示开始时安排 `highlight`。
13. `mascot_badge` 贴纸风讲解角色：`mood` 可选 `happy`、`thinking`、`confused`、`sweat`、`idea`、`pray`、`confident`、`surprised`，`style` 可选 `monocle`（默认）、`classic`、`minimal`，可填 `name`、`speech`、`accentColor`。配合 `step`（`params: { mood }`）切换情绪或 `highlight` 弹跳。
14. `kanban_board` 通用纸艺故事卡与多栏看板：`layout` 可选 `story_card`（彩色标签行故事卡）或 `columns`（多栏贴纸看板，如 `P0/P1/P2`），必填 `title` 与非空 `columns`（每栏含 `id`、`title`、可选 `tag`、`tone`: `accent|warm|cool|muted` 及非空 `cards`），配合 `fill` / `step` / `highlight` 逐条推进或聚焦。

## 扩展原语 `cosmic_scifi`

在 `objects` 加 `{ id: "earth", kind: "pack_widget", packId: "cosmic_scifi", widgetId: "wire_sphere", params: { label: "请求入口", colorMode: "blue" } }`。`params` 只传 JSON。组件自带按帧运动，字幕和旁白继续走各自轨道。

| `widgetId`     | 用途                       | 常用参数                                                                                |
| -------------- | -------------------------- | --------------------------------------------------------------------------------------- |
| `wire_sphere`  | 开场或系统全景的旋转线框球 | `label`、`sublabel`、`colorMode`（`gold`、`blue` 或默认青）、`rotSpeed`                 |
| `dial_gauge`   | 半圆仪表显示变化及阈值     | `title`、`safeRatio`（0–1）、`needleAngle`（0–180 度，省略则随进度扫动）、`warningText` |
| `terrain_peak` | 用网格峰值提示异常点       | `title`、`subtitle`、`accentColor`                                                      |
| `formula_card` | 给简短公式一个画面锚点     | `eyebrow`、`formula`（纯文字）、`caption`、`accentColor`                                |

## 八类语义动作

格式为 `{ id, targetId, kind, timing, durationTicks, params }`。每个 `targetId` 都匹配同场景某个对象的 `id`。`timing` 可用片段内刻度 `{ atTick: 60000 }`，或用 `{ anchor: { targetClipId, cueId, offsetTicks: 0 } }` 挂靠现有词或节点；涉及跨轨锚点，改配音后核对是否仍能解析。

| `kind`      | 典型用途                                                 |
| ----------- | -------------------------------------------------------- |
| `step`      | 递进代码/终端，代码用 `params: { to: 1 }`                |
| `highlight` | 高亮节点或对象，关系图可用 `params: { nodeId: "redis" }` |
| `connect`   | 在请求通过时点亮连线，可用 `params: { edgeId: "e2" }`    |
| `enqueue`   | 用队列节拍演示请求依次进入                               |
| `fill`      | 逐步填充矩阵或看板                                       |
| `compare`   | 在同一画面揭开数据对比                                   |
| `count`     | 驱动指标从 `fromValue` 向结果变化                        |
| `decompose` | 把公式分解为可逐步读懂的部分                             |

## 实拍透明包装模板

用 `propose_scene_template` 将卡片插入实拍片段上方的叠加轨。一句关键词选 `overlay_keyword_pop`，填 `keyword`，可附 `kicker`、`badge` 和 `subtitle`。连续要点选 `overlay_talking_callout`，填 `title` 和一至四条 `points`，用 `revealMode` 选择逐条、同时或按节拍显示。两套均可用 `placement` 选位、用 `accentColor` 调整强调色。

旅行开场用 `overlay_vlog_title` 叠加 `title`，可附 `subtitle` 和章节 `meta`。换地点用 `overlay_location_stamp` 标出 `location`，可附 `timeLabel` 和一句 `caption`。两套都能用 `placement` 选位，并为两行字幕留出空间。

纯音乐段落用 `overlay_letterbox_caption` 加上下黑边，可在下边带叠加居中短句 `caption` 和右侧日期 `dateStamp`。用 `barHeightRatio` 调整单侧高度、`barOpacity` 调整黑边浓度；有旁白字幕时抽帧检查下边带。三套都支持 `accentColor`。

## 参数化原理模板（讲原理优先选用）

讲解算法流程、逐词推演或数学公式时，**优先使用 `propose_scene_template` 的原理模板（`category: "principle"`）**，只需填写结构化 `props` 即可自动获得大字号层级、明暗主题适配、横竖屏自适应与由字幕实际 2 行排版推导的底部净空保护（含 `measureElements` 内容框上报）；**只有内置原理模板和 14 类原语都无法覆盖的独有机制时，才改用 `propose_custom_scene` 手写代码**。原理模板的 `props` 会按注册表严格校验，缺字段或类型不合法时宿主会返回字段级中文报错供即时修正。

`propose_scene_template` 支持两种投放目标（互斥）：

- **原位替换已有片段**：直接传 `propose_scene_template({ summary, clipId, templateId, props })`（主画面轨或叠加轨均可，可选 `takeId` / `takeLabel`，不可同时传 `startTick` / `trackId` / `clipTitle` / `durationTicks`）。宿主会在该片段上新增模板 take 并切换为当前 take，时间范围与原 take 完整保留，被定稿锁锁住时直接拒绝。**替换已有手写画面时务必直接传 `clipId`，不要再绕 `read_custom_scene_source` + `propose_custom_scene`**。
- **插入新片段**：传 `startTick`（可选 `trackId`、`clipTitle`、`durationTicks`）。`trackId` 缺省为首个主画面轨（须选空位），也可指向 `overlay` 叠加轨直接叠放。

用 `propose_scene_template` 原位替换已有片段示例：

```json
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

用 `propose_scene_template` 插入 Token 序列流水线示例（`beats` 前 5 项对应 5 个 token 吐出，后 2 项对应验收扫描与汇总）：

```json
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
```

用 `propose_scene_template` 插入公式推演舞台示例（`beats` 依次对应标题、`lhs`、每个 `terms` 项与 `result`）：

```json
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
```

用 `propose_scene_template` 插入矩阵与掩码网格示例（`steps: "region"` 时 `beats` 依次聚焦每个 `regions` 分区）：

```json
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
```

用 `propose_scene_template` 插入分布对比与正残差重采样示例（`beats` 依次对应两条分布展开、高光类别注释、差值 `a − b` 与归一化 `norm(max(0, a − b))`）：

```json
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
```

用 `propose_scene_template` 插入参数扫描曲线示例（`beats` 依次对应坐标轴、曲线 1、曲线 2、游标扫动、区间带与点标注）：

```json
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
```

用 `propose_scene_template` 插入时间线/甘特条对比示例（`beats` 依次对应基准组、对比组、共享时间游标、时间点标注与加速比结论）：

```json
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
```

用 `propose_scene_template` 插入多阶段 `stages` 示例（同一张分布图在 24 秒内依次推进「接受阴 → 高估晴 50% 接受 → 被拒后正残差归一化补给阴」，各阶段 `beats` 自动从该阶段 `at` 零点计起）：

```json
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
```

## 七套内置舞台

用 `propose_scene_template({ summary, templateId, startTick, trackId?, durationTicks?, props? })` 在主画面轨空位或叠加轨插入舞台模板候选，或直接传 `propose_scene_template({ summary, clipId, templateId, props? })` 原位替换已有片段，支持通过 `props` 自定义标题、指标与图标；也可直接经 `propose_storyboard_draft` 批量排布多幕模板。

| `templateId`             | 运行时 / 默认长度         | 用途与常用自定义 `props`                                                                                             |
| ------------------------ | ------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `three_hero_stage`       | Three.js / 300,000 ticks  | 金属几何体、光环、粒子与 Bloom，突出核心物件                                                                         |
| `canvas_blueprint_orbit` | Canvas 2D / 240,000 ticks | 工程网格、线框投影和坐标 HUD，支持 `title`、`subtitle`                                                               |
| `canvas_corkboard_stage` | Canvas 2D / 240,000 ticks | 软木板与木天平，讲取舍对照，支持 `title`、`leftLabel`、`rightLabel`、`tilt`                                          |
| `canvas_wish_pond_stage` | Canvas 2D / 240,000 ticks | 星夜许愿池与图标架，适合故事开场，支持 `badge`、`title`、`subtitle`                                                  |
| `canvas_chapter_title`   | Canvas 2D / 180,000 ticks | 矢量图标徽章与弹性章节片头，支持 `eyebrow`、`title`、`subtitle`、`icon`                                              |
| `canvas_metric_hero`     | Canvas 2D / 240,000 ticks | 前后同尺度核心指标反差卡，支持 `title`、`beforeLabel`/`beforeValue`、`afterLabel`/`afterValue`、`deltaBadge`、`icon` |
| `canvas_flow_pipeline`   | Canvas 2D / 240,000 ticks | 四节点矢量图标与流动光脉冲架构图，支持 `title` 与 `nodes: [{ label, icon }]`                                         |

## 模板运行时版本与一键刷新

每次通过 `propose_scene_template`、`propose_storyboard_draft` 或元素库物化到作品 `scenes/*.ts` 的模板源码，都会在首行写入机器可读标记 `// @linetest-template <templateId>@<runtimeVersion>` 并在候选 `payload` 中记录 `templateId`。当模板底座升级（如字幕净空、`measureElements` 或多阶段 0.3s dip 过渡改进）后，`preflight_export` 与 `inspect_frames` 会对版本落后的旧片段（含旧作品中无标记但可可靠识别的模板）给出温和提醒（非阻塞错误）。

收到「N 个模板可刷新」提醒时，直接调用 `propose_refresh_scene_templates` 即可把作品中所有可刷新的落后模板（保留原 `props` 与多阶段 `stages`）合并为**一张**待审修改卡（每个片段新增 take 并切换，旧 take 保留可切回），无需逐段手动重提；已定稿锁定、`props` 不再兼容当前 Schema 或无法可靠识别的片段会自动跳过并在返回结果中给出中文原因。

```json
{
  "summary": "一键刷新旧版原理模板至当前运行时",
  "clipIds": ["scene-3", "scene-6"]
}
```

省略 `clipIds` 即扫描全片；返修尚未接受的旧刷新卡时传入 `supersedesCardId` 即可取代旧卡。

## 特效与转场

用 `propose_effect` 提议单个特效/转场，联动多个命令时用 `propose_timeline_edit`。特效的 `range` 是相对宿主片段起点的整数 tick，`region` 是归一化区域。需要跟词或对象时加 `anchor` 或 `targetElementId`。

- `zoom` 带 `scale`，`focus` 带 `dim`。两者可用 `enterFraction` 与 `exitFraction` 指定进出比例（各 0–0.5），中段保持。`zoom` 的 `easing` 可选 `smooth`、`snappy`、`linear`。
- `annotation` 的 `shape` 可用 `circle`、`underline`、`leader`、`highlighter`、`brace`、`stamp`。引线、花括号、印章可带 1–32 字 `label`。缺省颜色沿用成片强调色，`color` 可传 #RRGGBB 或 #RRGGBBAA。
- `privacy` 用 `blur` 或 `mask` 遮盖敏感区域。 `cursor` 用 `smoothing` 与 `showClicks` 呈现点击轨迹。 `gain` 用 `gainDb` 及可选的 `fadeInTicks`、`fadeOutTicks` 控制音量。
- 转场用 `fromClipId`、`toClipId`、`durationTicks` 指定相邻片段与时长。选 `cut`、`fade`、`push`、`slide`、`wipe`、`semantic_morph`、`zoom_dissolve`、`dip_black`、`dip_white`。推进、滑入、擦除的 `direction` 可用 `left`、`right`、`up`、`down`；语义变形用同一 `morphId` 匹配两幕中的同一对象。
- 连续操作优先硬切，叠化用于时间流逝或柔和交接，章节切换才考虑过黑或过白。声画交错与微音效读 `timing_audio`，画面代码读 `custom_scene`。
