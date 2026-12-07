# Linetest 内置原语与自定义画面规范

## 一、14 类内置视觉原语（`PrimitiveObject`）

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

> 字幕样式与微音效：`visualTheme.subtitleStyle` 支持 `bar`（经典底条）或 `pill`（紧凑圆角深灰胶囊）；内置舞台模板支持 `three_hero_stage`、`canvas_blueprint_orbit`、`canvas_corkboard_stage`、`canvas_wish_pond_stage`；内置程序化微音效支持 `pop` / `whoosh` / `ding` / `check` / `type` / `swoosh` / `stamp` / `chime`。

上述动作的 `targetId` 均填写原语对象本身的 `id`。

---

## 二、8 类语义动作（`SemanticAction`）

每个动作均含：`id`、`targetId`（必须匹配同场景某个对象 `id`）、`kind`、`timing`（`{ "atTick": 60000 }` 或 `{ "anchor": { "targetClipId": "...", "cueId": "...", "offsetTicks": 0 } }`）、`durationTicks`、`params`。

- `step`：推进 `code_stepper` 或 `terminal_box` 步数（`params: { step: 1 }`）
- `highlight`：高亮指定元素或节点（`params: { target: "redis" }` 或 `{}`）
- `connect`：点亮关系图连线（`params: { edgeId: "e2" }`）
- `enqueue`：队列元素依次入队（`params: {}`）
- `fill` / `compare` / `count` / `decompose`：用于矩阵填充、对比高亮、数值递进与公式拆解。

---

## 镜头特效与转场

通过 `propose_effect` 添加特效或转场。对 `zoom` 和 `focus`，用 `enterFraction` 与 `exitFraction` 指定入场与退场各占特效时段的比例（各 0–0.5），中间保持。仅 `zoom` 可指定 `easing` 为 `smooth`、`snappy` 或 `linear`。
`annotation` 的 `shape` 可选圈注 `circle`、下划线 `underline`、引线 `leader`、荧光笔 `highlighter`、花括号 `brace`、印章 `stamp`。可用 `label` 写 1–32 字短注，用 `color` 设置 #RRGGBB 或 #RRGGBBAA 颜色。

转场可选硬切 `cut`、叠化 `fade`、推进 `push`、滑入 `slide`、擦除 `wipe`、语义变形 `semantic_morph`、缩放叠化 `zoom_dissolve`、过黑 `dip_black`、过白 `dip_white`。对推进、滑入、擦除可用 `direction` 指定 `left`、`right`、`up` 或 `down`。

## 三、自定义确定性画面（`propose_custom_scene`）

当内置原语不足以表达特定动态图形（如品牌片头、多层状态机、定制时间线动画）时，调用 `propose_custom_scene` 提交纯 TypeScript/JavaScript 文件。

### 必须遵守的沙箱契约

1. **入口函数**：导出单参数纯函数 `export function evalFrame(ctx: CustomSceneContext): string | { svg: string; elements?: { id: string; box: { x: number; y: number; width: number; height: number } }[] }`（同样支持 `export function renderFrame(ctx)` 或默认导出）。
2. **禁止项（静态扫描直接拦截）**：
   - 禁止 `import` / `export ... from` / `require`
   - 禁止 `Math.random`、`Date`、`performance`、`setTimeout` / `setInterval` / `requestAnimationFrame`
   - 禁止 `fetch`、`window`、`document`、`globalThis`、`process`、`eval`、`Function`
   - 禁止在 SVG 内嵌入 `<script>`、`foreignObject` 或 `on*=` 事件属性
   - 禁止返回 JSX，直接拼接/返回纯 SVG 片段字符串（渲染器会自动包裹在对应视口 `<svg>` 内）
3. **`ctx` 可用字段**：
   - `frameIndex`（全片帧号）、`localFrame`（片段内帧号）、`totalFrames`（片段总帧数）、`progress`（`0..1` 确定性进度）
   - `width`、`height`（横屏 `1920×1080`，竖屏 `1080×1920`，务必按比例布局！）
   - `fps`（`{ numerator, denominator }`）、`theme`（作品视觉配色：`background`、`foreground`、`accent` 与 `fontFamily`）、`props`（传入的自定义 JSON 参数）
4. **排版安全区**：主要内容请留白至少 `8%` 边距，竖屏时自动切换为纵向堆叠布局，确保 `inspect_frames` 零越界。

### 最小可用模板

```ts
export function evalFrame(ctx: {
  progress: number;
  width: number;
  height: number;
  theme: { background: string; foreground: string; fontFamily: string; accent: string };
  props: { title?: string; subtitle?: string };
}) {
  const { width, height, progress, theme, props } = ctx;
  const t = Math.min(1, Math.max(0, progress));
  const ease = 1 - Math.pow(1 - t, 3);
  const title = String(props.title ?? '技术流程演示');
  const subtitle = String(props.subtitle ?? '全链路确定性动画');
  const barW = Math.round(width * 0.42 * ease);
  const cx = width / 2;
  const cy = height / 2;
  return `
    <rect x="0" y="0" width="${width}" height="${height}" fill="${theme.background}" />
    <text x="${cx}" y="${cy - 24}" text-anchor="middle" fill="${theme.foreground}" font-size="${width < height ? 56 : 64}" font-weight="700">${title}</text>
    <text x="${cx}" y="${cy + 34}" text-anchor="middle" fill="${theme.foreground}" opacity="0.72" font-size="${width < height ? 28 : 30}">${subtitle}</text>
    <rect x="${cx - width * 0.21}" y="${cy + 72}" width="${barW}" height="6" rx="3" fill="${theme.accent}" />
  `;
}
```
