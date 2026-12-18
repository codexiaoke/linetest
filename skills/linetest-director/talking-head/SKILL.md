---
name: talking-head
description: 当用户要精剪口播或访谈，处理气口、重说、跳剪、逐词字幕或同步画中画时读。
---

# 口播精剪

## 先剪原声

用 `inspect_media` 传 `assetId` 和 `includeWords: true`，读 `cleanSegments`（`inSec`、`outSec`、`text`）。对照原话复核语气词、重复、长气口和整句重说的筛选结果，保留否定词、限定条件和有情绪的停顿。只有句级时间就不猜句内切点。云端转写须经 `ask_user` 的 `transcribe_consent` 授权。

用 `inspect_work` 核对已上轨部分。按原片入出点把保留段写入 `edit_timeline` 的 `ops`。用 `place_media` 顺接到 `main`，原速视频在工具支持时设 `syncVoice: true`，让原声与逐词字幕进入 `voice`，以原声为主时钟。超过 60ms 的同步段首尾各有 20ms 微淡化，环境噪声明显时加 `enhanceVoice: true`。不支持同步时用 `keepAudio: true` 保留原声。核对回执、词戳和实际轨道，避免双声。

## 跟着话意换镜，原声不断，人物大小窗必须有丝滑变形动画

- 抛出问题或给结论时回到全屏真人。用 `inspect_media` 的 `framesAtSec` 看切点两侧的脸和手势，跳剪处交替用原景和 `zoom: { scale: 1.12, target: "face" }`。
- 讲到新概念时用 `write_scene` 叠在 `overlay`，HTML 返回 `opaqueBackdrop: false`。按留白选头顶胶囊标题、胸下/侧边圆角概念卡或 01→07 逐项点亮的步骤轴，避开脸和字幕。
- **人物从全屏切到小画中画、切到分屏，或从小窗回到全屏时，严禁硬切瞬移**：必须在进场前 `0.55–0.70s`（或收尾 `0.55–0.70s`）用纯函数缓动（`easeOutCubic` / `easeInOutCubic`）连续插值讲者图层的 `left`、`top`、`width`、`height`、`border-radius`、白边与阴影，保证首帧与上一段末帧像素严格衔接；同时让深色底板、纸卡或图解在背景层错拍渐显滑入。
- 解释原理时让全屏讲者丝滑缩进右下角圆形白边或竖向圆角人像窗，主区展示全屏图解。用 `write_scene` 的 HTML 视频引用 `lt-asset://<id>?in=...&out=...`；以原片入点加镜头在保留段内的偏移对口型，跨剪口就分镜。
- 软件实操或案例对比用非对称分屏（16:9 可左 65% 图解/录屏 + 右 35% 讲者，9:16 可上 62% 图解/录屏 + 下 38% 讲者），进出同样用连续缩放位移衔接，操作完成后丝滑放大回全屏真人。

## 证据、字幕与声音

网页、论文、财报或新闻截图用 `write_scene` 装成微倾斜的纸卡，加软投影。先露出处，读到关键句时用黄色荧光笔逐行扫过，再用局部放大框看数字和单位。翻页配 `paper_flip`，划线配 `marker`，相邻动作只选一个。

竖屏或快节奏知识口播优先用 `{ op: "set_style", visualTheme: { subtitleStyle: "kinetic_bold" } }`，按意群留短句。长访谈或纪录片用 `cinema`。长口播按章节情绪选底乐，用 `set_audio` 开 `ducking: true`。弹卡用 `pop`，切场用 `whoosh`，扫线用 `swoosh`，点击用 `click`，揭晓用 `ding`。所有微音效合计每 4–8 秒最多一次。

用 `preview_canvas` 查切点、口型和最长字幕，再加 `video: true` 听混音小样，检查字头、尾音和底乐闪避。
