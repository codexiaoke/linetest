---
name: product
description: 当用户要做产品宣传、开箱或测评视频，需要卖点结构、部件标注、参数卡或前后对比时读。
---

# 产品介绍

观众关心的是「它能帮我解决什么问题」。每个卖点都要落到一个看得见的场景上。

## 转化结构

1. **钩子（前 3 秒）**：最惊艳的一个画面，例如产品在用的瞬间或前后对比。
2. **痛点场景**：用一个具体场景演出用户现在的麻烦。
3. **核心功能特写**：2–4 个卖点，每个 = 一句话利益 + 一个演示镜头 + 一个证据（参数、对比或实测），最重要的放最前。
4. **量化对比**：用前后对比或同尺度数据让差异可见。
5. **行动收口**：价格、购买方式或下一步，一句话说完。

测评类在卖点后加「缺点或适合谁」，可信度更高。

## 真实性

- 严禁编造卖点：只写用户给出的卖点与资料，不补无法证明的说法，也不说「最强」「第一」；不承诺产品做不到的事。
- 第一版就写出每个卖点的旁白并对齐演示镜头；同一个数字在画面和旁白里一致。
- 价格、参数在片中出现两次以上时建成作品数据，用 `{"$var": "..."}` 变量绑定，细节见 `timeline-basics/references/commands.md`。

## 镜头语言

- 产品全景、使用场景、细节特写交替，不连续同景别；功能演示时推近正在变化的部位，用 `zoom` 或 `focus` 引导视线。软件操作演示见 `screen-capture`；App 或网页可把录屏放进样机容器（`packaging/references/templates.md`）。节奏偏快，约每 2–3 秒一次变化。

## 包装

- 指向部件：`overlay_part_callout`，标签只写两三个字；录屏与静态画面可用 `annotation` 的 `leader` 或 `circle`。
- 参数与亮点：叠在镜头上用 `html_talking_tech_hud`，整幕多格展示用 `html_bento_showcase`，操作演示用 `html_app_walkthrough_frame`（支持 `phone` / `desktop` 与 `enable` / `disable` / `tap`）；只放与卖点直接相关的两三项。
- 前后对比用 `overlay_split_screen`（支持 `splitRatio` 非对称比例），纯数字反差用 `html_keynote_stat_hero`；价格放片尾，用 `overlay_price_tag` 或 `html_outro_cta_card`。
- 底乐、微音效数值见 `voice-audio/references/audio.md`（产品片常用 `tech_pulse` 或 `minimal_focus`，卖点揭晓配 `ding` 或 `pop`）。

## 检查

流程见 `review`。额外核对：卖点与用户资料一致，参数无误，没有承诺做不到的事。
