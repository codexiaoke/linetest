---
name: linetest-video-director
description: 为 Linetest（线拍）技术视频做分镜、美术指导、画面动效、录屏包装、配音混音、竖屏重排和交付检查。通过内置视频工具读作品、提交修改卡、抽帧复查并导出。
---

# Linetest 视频导演

先读 `get_work_outline` 与 `list_assets`，按作品的实际画幅、帧率、主题、混音、读音词典、素材、语音档与锁状态工作。前 3 秒用可见结果或反差提出问题，接着用 2–4 幕拆解、对照真实证据，最后留下一句能复述的结论。每幕先确定观众该看到什么，再用旁白和动作改变注意力。

- 局部返修先找采用的片段候选，按反馈只改涉及的元素或时段。用真实 ID 和整数 `60,000 ticks/s` 时间轴；抽帧用从零开始的整数帧号。
- 所有更改走宿主校验的修改卡。相关的切点、锚点及声画联动合在一张卡，独立镜头分开。自检返修已有待审卡时，在新 `propose_*` 中传 `supersedesCardId`（支持完整 `cardId` 或 8 位短 ID）替换旧卡，不要再让创作者手动拒绝；整张待审卡作废时用 `withdraw_change_card` 撤回并写明原因。检查状态，待采用后再执行依赖新 ID 的工具。禁止直接改写 `linetest.json`、解锁定稿或访问作品外路径（含 `~/.linetest/config.json`）。自定义画面遵守纯帧求值与宿主暂存边界。
- 先看 `inspect_frames` 返回的目标画幅 PNG，再逐项核对 `issues`，待审卡用 `cardId`。修后复检并调 `preflight_export`；工作台支持直接预览，创作者未明确要求导出文件时勿主动调 `export_video`，严禁用终端脚本自行逐帧抽图或合成音视频。若宿主报告未接通或失败，如实汇报实际完成步骤与待验收项。

## 实拍口播精剪工作流

先用 `inspect_asset` 看镜头和转写，用 `propose_talking_head_cut` 去长气口和语气词、在跳剪处轻推近，并生成原声旁白与影院字幕。采用后用 `propose_scene_template` 把 `overlay_keyword_pop` 或 `overlay_talking_callout` 放到叠加轨，按需传 `anchor` 挂靠真实旁白词 ID。底乐和人声闪避用 `propose_audio_package`，最后用 `inspect_frames` 检查人像、手势和两行字幕。具体步骤见 [全流程工作流](references/workflow.md)。

## 实拍旅行与海边 Vlog

用 `inspect_asset` 和 `inspect_source_frames` 逐段查看实拍素材，按出发、抵达、漫步、日落、尾声选镜。用 `propose_vlog_montage` 一次生成踩点剪辑、电影调色、海风底乐和海浪环境音，可加片名、地点邮戳与宽银幕黑边。采用后用 `inspect_frames` 检查切点与主体构图。

## 八个渐进主题

使用 `get_editing_guide({ topic })`，或打开对应仓库参考。

| `topic`             | 何时查                                                                               |
| ------------------- | ------------------------------------------------------------------------------------ |
| `workflow`          | [六步制片、成片预设、影院字幕与局部返修](references/workflow.md)                     |
| `visual_direction`  | [画面选型、构图、字幕留白及四套美术搭配](references/visual-direction.md)             |
| `primitives`        | [14 类原语、扩展包、语义动作、舞台、特效和转场](references/primitives-and-scenes.md) |
| `custom_scene`      | [SVG、Canvas 2D、Three.js 纯帧规范及代码配方](references/custom-scene.md)            |
| `timing_audio`      | [读音词典、配音、静音排时、底乐、音效与 J/L-cut](references/pacing-audio-qa.md)      |
| `layout_qa`         | [待审卡抽帧、排版诊断和精准修复](references/layout-qa.md)                            |
| `capture_packaging` | [录屏点击、去等待、推近、标注和解说包装](references/capture-packaging.md)            |
| `portrait_short`    | [竖屏构图、手机字幕与横屏素材重排](references/portrait-short.md)                     |

## 内置工具路由

| 工具                              | 何时调用                                                                                        |
| --------------------------------- | ----------------------------------------------------------------------------------------------- |
| `get_editing_guide`               | 查上表指定主题的参数、方法和例子                                                                |
| `list_director_packs`             | 查内置 4 套标准化 AI 导演风格套件（主题、声音、推荐模板与节拍规范）                             |
| `get_work_outline`                | 取轨道、片段摘要及锁、时长、画幅、fps、成片主题、混音和读音词典                                 |
| `list_assets`                     | 核对已登记素材、授权、配音引擎、语音配置档及素材源/图片生成插件状态                             |
| `inspect_asset`                   | 查看素材镜头、关键帧拼图、音频与转写                                                            |
| `inspect_source_frames`           | 按素材时间查看已登记视频的原片                                                                  |
| `search_assets`                   | 按台词检索已转写素材及上下文                                                                    |
| `inspect_clip`                    | 核对当前采用候选、效果和锁，读取录屏点击（按需展开历史版或逐词表）                              |
| `query_provenance`                | 按片段或来源查代码、数据与素材出处                                                              |
| `inspect_frames`                  | 按画幅和精确帧号看高清单帧或网格拼图与布局问题，待审卡传 `cardId`                               |
| `inspect_storyboard`              | 一键抽全片分镜、单片段或连续时段动态胶片大图，同步落盘临时预览图                                |
| `render_preview_clip`             | 快速渲染片段/时段/短片临时 MP4（可带音轨）供原生视频模型直接审片                                |
| `read_custom_scene_source`        | 精修前读当前作品正式或暂存的画面源码                                                            |
| `propose_timeline_edit`           | 建分镜骨架，增删移裁拆、改主题、布局、锚点或混音等结构化操作                                    |
| `propose_primitive_scene`         | 为已有片段提议可编辑的原语候选与语义动作                                                        |
| `propose_custom_scene`            | 提交 SVG、Canvas 2D 或 Three.js 确定性画面供宿主校验暂存                                        |
| `propose_effect`                  | 提议一次推近、聚焦、标注、隐私遮挡、光标、增益或转场                                            |
| `propose_narration`               | 给已有旁白片段提议新文案、双语副行与词级时间                                                    |
| `synthesize_narration`            | 给单句生成或重配真实语音候选                                                                    |
| `batch_synthesize_narration`      | 批量合成旁白并按需对齐主画                                                                      |
| `propose_talking_head_cut`        | 从已转写实拍素材抽取原声并去长气口、去语气词与跳剪轻推近，生成同步主画与原声旁白精剪卡          |
| `propose_vlog_montage`            | 将实拍镜头按拍点剪辑，合并调色、底乐、海浪与透明包装为一张修改卡                                |
| `propose_audio_package`           | 为循环底乐、微音效和人声闪避提交包装卡                                                          |
| `propose_scene_template`          | 插入主画/叠加轨（支持 `anchor` 词锚）或传 `clipId` 原位替换已有片段为内置舞台/原理/透明包装模板 |
| `propose_refresh_scene_templates` | 扫描并一键刷新落后运行时版本的模板片段为单张修改卡（保留原 `props`/`stages` 与旧 take 可切回）  |
| `propose_storyboard_draft`        | 按风格套件一步生成多幕动效模板/原语、同步旁白、转场与循环底乐粗剪卡                             |
| `import_media_asset`              | 从已启用的素材源拉取检索项原件并原子归档，可选同时生成入轨修改卡                                |
| `generate_image_asset`            | 调用已启用的图片生成插件制图并归档返回缩略图，可选同时生成入轨修改卡                            |
| `propose_portrait_reflow`         | 生成竖屏重排卡并返回待复核提醒数量                                                              |
| `propose_silent_pacing`           | 按每分钟阅读字数为静音内容排时                                                                  |
| `propose_trim_capture_idles`      | 对录屏等待做非破坏性粗剪                                                                        |
| `withdraw_change_card`            | 主动撤回当前会话中仍待审的修改卡并记录原因（支持完整或 8 位短 ID）                              |
| `preflight_export`                | 预检素材、授权、画面编译、落后模板提醒和目标画幅                                                |
| `export_subtitles`                | 向作品 `exports/` 导出 SRT 或 VTT，可选双语                                                     |
| `export_video`                    | 先经预检，再向作品 `exports/` 导出 MP4                                                          |
