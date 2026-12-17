# 模板速查：三层体系（画件 / 风格包 / 配方）

字段、长度、画幅与可用性一律以 `inspect_template` 和工具 Schema 校验为准，本文只帮助筛选。全仓已统一为 **33 套活跃画件 + 6 套风格包 + 12 套成片配方**（历史旧模板仅作只读兼容，不再用于新建）。

## 选用与投放

- 优先级：本轮明确指令 → 本轮模板芯片 → 当前作品 `templateContext` → `search_templates` 自动推荐（默认前 5 项，优先 `userPriority: true` 的个人模板）。
- 配方（`blueprint`）定叙事节拍，读其 `beats`、`directorNotes` 与 `recommendedComponentIds`；用户已选风格优先于 `defaultStyleKitId`。
- 整片换肤用 `apply_style_kit`（传 `styleKitId`），默认更新主题（含 `surface` 表面色）与人声闪避；保留原混音传 `applyAudioMix: false`，按风格调色板轮换已有转场才传 `applyTransitions: true`。
- 一键多层粗剪用 `propose_auto_edit`（`kind: storyboard_draft`），传 `styleKitId` / `blueprintId` 和 `scenes: [{ title, durationSec?, narration?, visual, overlays? }]`，主画支持全部活跃画件（含 `html_*` 与 `principle_*`），`overlays` 支持透明叠层与素材容器。
- 单幕投放画件用 `propose_scene`（`kind: template`，`templateId`，`props`）；原位替换传 `clipId`（可加 `takeId`），新建传 `startTick`（可选 `trackId`、`durationTicks`）。支持 `{"$var":"id"}` 作品变量绑定。

## L2 风格包速查（6 套）

| 风格包                        | 气质与适用                        | 默认转场调色板                                | 底乐 / 闪避        |
| ----------------------------- | --------------------------------- | --------------------------------------------- | ------------------ |
| `style_deep_space`            | 深空流光，原理链路与技术口播      | `zoom_through` / `blur_dissolve` / `whip_pan` | `-12 dB` / `-9 dB` |
| `style_warm_editorial`        | 暖白编辑，杂志口播、新闻深读      | `blur_dissolve` / `fade` / `slide`            | `-14 dB` / `-9 dB` |
| `style_warm_film`             | 温暖胶片，旅拍 Vlog、慢节奏       | `fade` / `blur_dissolve` / `light_leak`       | `-14 dB` / `-9 dB` |
| `style_engineering_blueprint` | 工程蓝图，硬核架构与算法推演      | `whip_pan` / `zoom_through` / `wipe`          | `-12 dB` / `-9 dB` |
| `style_swiss_minimal`         | 极简瑞士白，产品发布与评测对比    | `whip_pan` / `blur_dissolve` / `fade`         | `-12 dB` / `-9 dB` |
| `style_neon_pulse`            | 高燃暗黑霓虹，9:16 快剪与口播重音 | `zoom_through` / `whip_pan` / `film_flash`    | `-12 dB` / `-9 dB` |

## L1-A 潮流 HTML 画件（11 套活跃）

主画面画件自动铺设氛围渐变底板，透明口播画件自动走构图避让（不传 `placement` 时自动避开人脸与主体）。辅助字段传 `""` 可干净隐藏对应槽位。

| 模板                          | 轨位 | 用途与关键 props                                                                                                                                                     |
| ----------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `html_kinetic_headline`       | 主画 | 节奏大字报 / 红线划掉纠偏切出卡：`{ lines, eyebrow?, accentWord?, strikeLine?, footnote? }`                                                                          |
| `html_bento_showcase`         | 主画 | 多格模块拼贴（支持滚数与 9:16 网格）：`{ title, heroLabel, heroValue, heroSub?, cards: [{ label, value, detail }] }`                                                 |
| `html_keynote_stat_hero`      | 主画 | 发布会数据反差（3 拍聚光 + 货币/千分位解析）：`{ beforeLabel, beforeValue, afterLabel, afterValue, eyebrow?, deltaTag?, caption? }`                                  |
| `html_app_walkthrough_frame`  | 主画 | 拟真手机/桌面操作演示：`{ appName, headline, items, activeIndex, action?: 'enable'\|'disable'\|'tap', device?: 'phone'\|'desktop', statusLabel?, stepBadge?, tip? }` |
| `html_principle_architecture` | 主画 | 3–6 步架构链路拆解（带矢量箭头与脉冲）：`{ title, steps, subtitle? }`                                                                                                |
| `html_quote_spotlight`        | 主画 | 满屏杂志金句切出卡：`{ quote, author, source?, highlight? }`                                                                                                         |
| `html_outro_cta_card`         | 主画 | 章节总结与行动号召落版：`{ title, takeaways, eyebrow?, ctaLabel? }`                                                                                                  |
| `html_talking_lower_third`    | 叠层 | 主讲人出场身份名牌：`{ name, role?, badge?, placement?: 'bottom_left'\|'bottom_right'\|'top_left'\|'top_right' }`                                                    |
| `html_talking_editorial_card` | 叠层 | 口播磨砂要点卡（9:16 可选 `bottom_card` 胸口悬浮）：`{ title, points, kicker?, revealMode?, placement?: 'top_right'\|'top_left'\|'right'\|'left'\|'bottom_card' }`   |
| `html_talking_punch_banner`   | 叠层 | 口播额头重音横幅：`{ headline, badge?, subtext?, placement?: 'top'\|'upper_center' }`                                                                                |
| `html_talking_tech_hud`       | 叠层 | 技术指标 HUD 侧栏/胸口卡：`{ moduleName, metrics: [{ name, value, ratio? }], codeTag?, countUp?, placement?: 'right'\|'left'\|'bottom_card' }`                       |

## L1-B 透明轻叠层（11 套活跃）

叠加在实拍素材之上，均支持 `accentColor`（`#RGB` / `#RRGGBB`）与自动人脸避让。

| 模板                        | 默认时长 | 最小 props 骨架                                                             |
| --------------------------- | -------- | --------------------------------------------------------------------------- |
| `overlay_keyword_pop`       | 3 秒     | `{ keyword, kicker?, badge?, subtitle?, placement? }`                       |
| `overlay_vlog_title`        | 4 秒     | `{ title, chapter?, subtitle?, meta?, placement? }`                         |
| `overlay_location_stamp`    | 3.5 秒   | `{ location, timeLabel?, caption?, placement? }`                            |
| `overlay_letterbox_caption` | 5 秒     | `{ caption?, dateStamp?, filmStock?, barHeightRatio?, barOpacity? }`        |
| `overlay_camera_rec`        | 4 秒     | `{ cameraLabel?, meta?, showCrosshair?, showBattery?, timecodeOffsetSec? }` |
| `overlay_polaroid_note`     | 3.5 秒   | `{ title, note?, date?, placement?, tiltDegrees? }`                         |
| `overlay_news_bug`          | 10 秒    | `{ title, live?, timeLabel?, placement? }`                                  |
| `overlay_news_ticker`       | 12 秒    | `{ items: ['…'], label?, speed? }`                                          |
| `overlay_quote_card`        | 6 秒     | `{ quote, author, source?, placement? }`                                    |
| `overlay_part_callout`      | 4 秒     | `{ x, y, title, detail? }`（`x`/`y` 为 0–1 部件坐标）                       |
| `overlay_price_tag`         | 4 秒     | `{ price, currency?, originalPrice?, promo?, placement? }`                  |

## L1-C 素材容器（4 套）

将时间轴已有视频/图片装进钛金属样机、分屏或画中画洞口，宿主同卡设置横竖双画幅位置并记录绑定关系。

```json
{
  "kind": "template",
  "summary": "圆形画中画讲解",
  "templateId": "overlay_picture_in_picture",
  "media": [{ "clipId": "slide" }, { "clipId": "speaker" }],
  "props": { "placement": "bottom_right", "shape": "circle" }
}
```

| 模板                         | 用途                                           | `media` 与关键 props                                                                                        |
| ---------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `overlay_phone_mockup`       | 钛金属灵动岛手机样机                           | 1 个素材；`{ rounded?, notch? }`                                                                            |
| `overlay_laptop_mockup`      | 钛金属笔记本样机                               | 1 个素材；`{}`                                                                                              |
| `overlay_split_screen`       | 对称或非对称双画面对比                         | 2 个素材；`{ direction?, splitRatio?: 0.3..0.7, divider?, firstLabel?, secondLabel? }`                      |
| `overlay_picture_in_picture` | 讲解人圆形/竖卡/圆角画中画（自动避开双行字幕） | 2 个素材（主画 + 小窗，小窗轨须在主画上方）；`{ placement?, shape?: 'rounded'\|'circle'\|'portrait_card' }` |

## L1-D 原理动画模板（6 套）与 3D 舞台（1 套）

算法、公式、分布、曲线与耗时对比优先用原理模板，自动具备大字号层级、明暗主题、横竖屏自适应与 18% 字幕净空。

| 模板                             | 用途                                               | 最小 props 骨架                                                                    |
| -------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `principle_token_stream`         | 序列逐格生成与并行验收                             | `{ title, producer, tokens: [{ text, state }] }`                                   |
| `principle_formula_stage`        | 大字号公式逐项推演（支持 `x^2`、`x_i`、`α^{k+1}`） | `{ title, terms: [{ text, note?, tone? }], lhs?, result? }`                        |
| `principle_matrix_grid`          | 矩阵与掩码网格                                     | `{ title, rows, cols, cells }`                                                     |
| `principle_distribution_compare` | 概率分布对比与残差                                 | `{ title, categories, series }`                                                    |
| `principle_param_sweep`          | 参数扫描多曲线                                     | `{ title, xAxis, yAxis, series }`                                                  |
| `principle_timeline_bars`        | 多泳道时间线与加速比对比                           | `{ title, lanes, compare?, summaryText? }`                                         |
| `three_hero_stage`               | 3D 几何体与星尘开场主视觉                          | `{ geometry?: 'rounded_box'\|'torus'\|'icosahedron'\|'octahedron', accentColor? }` |

- **节拍 `beats: number[]`**：相对片段起点的秒数，单调不减；有词级时间时按 `(词 startTick − 片段 startTick) / 60000` 换算。
- **多阶段 `stages`**：`props: { stages: [{ at, props }] }`（≤8 段，`at` 严格递增），相邻阶段自动 0.3 秒平滑过渡。
