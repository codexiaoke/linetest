---
name: packaging
description: 当用户要给画面加关键词、要点卡、人名条、标注、图表等包装元素，或要选用模板、原语、舞台时读。
---

# 画面包装

素材负责真实，包装负责表达。包装是压在素材上的透明层，或代码画出的整幕画面；好的包装让观众更快看懂，而不是让画面更满。

## 先看用户选了什么

按大纲里的 `templateContext` 和画廊芯片逐项 `inspect_template`。没有指定时用 `search_templates` 按题材、画幅筛选，优先个人模板。配方定节拍，风格包用 `apply_style_kit` 统一全片，画件用 `propose_scene`（`kind: template`）投放。选模速查见 `templates.md`。

## 决策树

1. 标准模板或原语能清晰表达，优先用模板，其次原语，再次特效，不为能用现成的需求写代码。
2. 需要定制交互、仿真界面或复杂叙事画面，用 `custom-scene`：HTML 优先，Canvas 2D 用于数据图与算法演示，Three.js 用于真三维。

| 想表达                                                 | 用什么                                                                                                                                 | 参考            |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| 口播名牌、要点卡、重音横幅、指标 HUD、关键词           | `html_talking_lower_third`、`html_talking_editorial_card`、`html_talking_punch_banner`、`html_talking_tech_hud`、`overlay_keyword_pop` | `templates.md`  |
| 标题大字报、纠偏切出卡、模块拼贴、数据反差、引文、收尾 | `html_kinetic_headline`、`html_bento_showcase`、`html_keynote_stat_hero`、`html_quote_spotlight`、`html_outro_cta_card`                | `templates.md`  |
| 样机、分屏与圆形/竖卡画中画                            | `overlay_phone_mockup`、`overlay_laptop_mockup`、`overlay_split_screen`、`overlay_picture_in_picture`                                  | `templates.md`  |
| 引语、数据、对比、指标、代码、终端、关系图             | 14 类原语，`propose_scene`（`kind: primitive`）                                                                                        | `primitives.md` |
| 算法流程、公式推演、分布对比、耗时甘特                 | 6 套原理模板与 `html_principle_architecture`                                                                                           | `templates.md`  |
| 3D 几何开场主视觉                                      | `three_hero_stage`                                                                                                                     | `templates.md`  |
| 圈、划线、引线、推近、聚焦、遮挡隐私                   | 特效                                                                                                                                   | `effects.md`    |
| 相邻幕的转场                                           | 转场                                                                                                                                   | `effects.md`    |
| 演示软件或网页操作                                     | 界面复刻                                                                                                                               | `ui-replica`    |
| 以上都做不到的画面                                     | 自定义画面                                                                                                                             | `custom-scene`  |

## 摆放规则

- **不挡人**：包装放在人物留白一侧，不压脸、手势和主体。`inspect_asset` 的 `composition` 给出 `faceCount`、`subjects`、`text`、`emptyArea`（框为 0–1 比例）；优先放进 `emptyArea`。没有 `composition` 表示还没分析完，`emptyArea` 为 `null` 表示画面满了，改用不透明底板或放到下一镜。素材被裁切、缩放或改竖屏后位置会变，放好后抽帧确认。
- **字幕净空统一为底部 18%**（竖屏同为 18%，双语按两行检查）；四周留 8–10% 安全边距。
- **一帧三四组**：同一画面最多一个主体、一组标签、一个证据或对照，再加字幕；元素用 `anchor` 挂靠旁白词，说完退场。
- **克制**：一分钟两三处高光即可，连续堆文字卡是最常见的失败。

## 风格与复用

一条片子用一套成片主题和字幕样式（见 `themes.md`），同一对象在前后镜头里保持同样的颜色和位置。延续系列风格时先 `search_templates(source: 'user')`，优先 `userPriority: true` 的结果，`inspect_template` 核对参数和画幅后复用。

参考文件（`read_skill`）：`primitives.md`（原语选用）、`templates.md`（模板速查）、`effects.md`（特效与转场）、`themes.md`（主题与字幕）。
