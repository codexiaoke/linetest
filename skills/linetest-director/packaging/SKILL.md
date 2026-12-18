---
name: packaging
description: 当用户要给实拍加标注、字幕以外的信息、分屏样机、转场，或指定画件与风格时读。
---

# 实拍与包装

先看观众此刻该看哪里。打开 `inspect_media` 的原片帧或图片，对照 `composition` 里的人脸、主体、文字和 `emptyArea`。空白区为空时可等镜头变化再上字，或让出位置单独切一幕。缺少构图数据时看原图判断。

- 讲述中的补充信息用 `write_scene` 放到 `overlay`，HTML 返回 `opaqueBackdrop: false`，让名牌、引线或数据跟讲述一起出现。拿掉包装再看一眼，若信息完全重复，可以省去。
- 要让素材随版式运动，直接在 HTML/SVG 用 `ctx.asset` 放入原图或同步视频。比如用剪贴簿抠边围住活动视频窗，配一张定格图做前后对照。画幅变化时一起重排。
- 留出字幕安全区，看最长一句和双语同屏时的实际高度。抽查运动中和落稳后的画面，尤其是手势、脸、画内文字与图表底轴。换过焦点或裁切后再用 `preview_canvas` 看一次。

本轮标记的创作模板从 `inspect_work` 的 `outline.templateContext.guide` 读取，按用户最新要求和素材事实取舍。旧配方与风格芯片用 `templateId` 核对。未指定时可自由设计，需要现成画件时查 `templates.md`。镜头连接见 `effects.md`，色彩与字幕见 `themes.md`。
