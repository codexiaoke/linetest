<p align="center">
  <img src="apps/desktop/build/icon.png" width="88" height="88" alt="Linetest 标志">
</p>

<h1 align="center">Linetest · 线拍</h1>

<p align="center"><strong>会说话，就会做视频。</strong></p>

<p align="center">
  <a href="https://github.com/codexiaoke/linetest-releases/releases/latest">下载桌面端</a> ·
  <a href="#剪第一条视频">快速开始</a> ·
  <a href="#从源码运行">从源码运行</a> ·
  <a href="CONTRIBUTING.md">参与贡献</a> ·
  <a href="LICENSE">MIT 许可</a>
</p>

Linetest 是一款用对话剪视频的桌面应用。给 AI 导演一段口播、几段旅行素材，或者一个想讲清楚的概念。它把画面、字幕、旁白和配乐排到时间轴上，你可以先试看，再决定保留哪些修改。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/workbench-dark.png">
  <img src=".github/assets/workbench-light.png" alt="Linetest 工作台。左侧是四张咖啡图解，中间预览片头，下方显示画面、旁白和配乐，右侧有一张将配乐调低 3 分贝的待审修改卡。">
</picture>

_桌面端工作台截图。画面使用[手冲咖啡示例](website/js/stage-canvas.js)，对话和时间轴为演示数据。_

## 剪第一条视频

**1. 安装桌面端。** 到[最新发行版](https://github.com/codexiaoke/linetest-releases/releases/latest)下载对应文件。源码和安装包分开托管，安装包附带媒体处理工具，无需先装开发环境。

| 平台                   | 下载文件                             |
| ---------------------- | ------------------------------------ |
| macOS 13+ · Apple 芯片 | `.dmg`，将 Linetest 拖到「应用程序」 |
| Windows 10/11 · x64    | `.exe` 安装程序或 `.zip` 免安装版    |

当前内测安装包尚未签名，首次启动提示和已知限制见[发行说明](https://github.com/codexiaoke/linetest-releases/releases)。

**2. 接上你的 AI。** 打开「设置 → AI 导演」，选一种方式即可。

- **已有本机智能体**，选择电脑上已安装并登录的 Codex、Claude Code 等可用通道。
- **使用模型 API**，选择内置导演，选厂商和模型，填写自己的 API 密钥并运行连接测试。也可使用自定义 OpenAI 兼容接口。想让导演看懂画面或截图时，选支持图片输入的模型。

**3. 新建作品，试一条不用拍素材的短片。** 在右侧对话框选择「逐项审批」，发送下面这段话。

> 做一条 20 秒的横屏小科普，讲手冲咖啡为什么要先闷蒸。用图解画出咖啡粉排气，再并排对比直接注水和先闷蒸。先做无配音版，配中文字幕和轻音乐。

**4. 试看，再改一处。** 在导演发来的修改卡上点「试看」。接受后，在时间轴上选中对比镜头，试着把这段话发给导演。

> 这段多留两秒。把“先闷蒸”那一侧的气泡画大一点，开头和配乐都别动。

满意的片段可以右键选择「这段满意，定稿」。后续修改碰到定稿内容时，导演需要等你解锁。最后点右上角「导出 MP4」。

## 带着素材来剪

| 你手上的素材                                               | 可以直接对导演说                                                       |
| ---------------------------------------------------------- | ---------------------------------------------------------------------- |
| [一段口播](skills/linetest-director/talking-head/SKILL.md) | 去掉重复和太长的停顿，保留自然换气。字幕里突出三个关键词。             |
| [旅行视频](skills/linetest-director/vlog/SKILL.md)         | 按散步、日落、烟花的顺序剪成 30 秒。开头留海浪声，最后一朵烟花放完整。 |
| [软件截图](skills/linetest-director/ui-replica/SKILL.md)   | 用这张截图做一段操作演示，镜头推近搜索框，输入“咖啡”，再点击搜索。     |
| [产品照片](skills/linetest-director/product/SKILL.md)      | 标出机身上三个接口的位置。把两处价格绑在一起，之后改价只改一次。       |
| [系列课程](skills/linetest-director/course/SKILL.md)       | 沿用上一节的字幕和配色，给这节课做一版开场，保留已定稿的片头。         |

口播精剪和台词搜索需要转写。先在「设置 → 语音识别」接入[本地识别服务](docs/ASR-MCP-PROTOCOL.md)或云端识别。要让导演替你念稿，去「设置 → 配音」选择音色。单窗口录屏和系统朗读仅在 macOS 提供，单窗口录屏需要 macOS 14 或更新版本。

## 改片时能控制什么

- **指定位置。** 从素材库引用一句台词，在预览里框选一块画面，或在时间轴上选一段时间。导演收到你的话时也会收到这些引用。
- **保留备选。** 同一片段可以留多个画面或旁白版本。整片方案可以一起试看，也可以展开查看每张修改卡。当前打开作品期间可以逐卡撤销，有依赖的改动需要先撤销后续卡。
- **复用同一条片。** 让导演把横屏重排为 9:16，另剪一版精华，或导出 SRT / VTT 字幕、PNG 封面。要继续在其他剪辑工具里合成，还可以单独导出带透明通道的 ProRes 4444 包装层。

## 作品和数据存在哪里

作品保存在你选择的文件夹里，`linetest.json` 记录时间轴与素材引用。备份时请保留整个作品目录，以及仍从外部路径引用的原始素材。

渲染和导出在本机完成。使用内置导演时，对话和导演查看的画面会发给所选模型厂商。外部智能体按各自配置运行，云端语音识别会发送音频，云端配音会发送旁白文本。模型和语音服务可能另行计费。

## 从源码运行

项目使用 [Node.js 24.15.0](.nvmrc) 和 [pnpm 10.33.3](package.json)。准备好环境后，运行以下命令启动桌面端。

```sh
git clone https://github.com/codexiaoke/linetest.git
cd linetest
pnpm install --frozen-lockfile
pnpm dev
```

开发环境要分析视频或使用 FFmpeg 导出，需要通过许可检查的 LGPL 版 `ffmpeg` 和 `ffprobe`。macOS Apple 芯片可运行 `pnpm build:ffmpeg` 本地构建。已有兼容版本时，可在「设置 → 通用」指定 FFmpeg 路径。另见 [macOS 单窗口录屏构建](native/mac-capture/README.md)和 [Windows 打包说明](docs/RELEASING.md)。

## 参与开发

| 想做什么                   | 从哪里看起                                                                                               |
| -------------------------- | -------------------------------------------------------------------------------------------------------- |
| 改进导演的选镜、节奏或表达 | [导演技能](skills/linetest-director/README.md) · [科普示例](skills/linetest-director/explainer/SKILL.md) |
| 修改工作台或接入智能体     | [桌面端](apps/desktop/src) · [技术架构](docs/ARCHITECTURE.md)                                            |
| 研究剪辑、画面与动画       | [时间轴引擎](packages/core/src) · [场景渲染](packages/scene-runtime/src)                                 |
| 扩展工具、素材源和服务     | [公共协议](packages/contracts/src) · [插件接口](packages/plugin-sdk/src)                                 |

遇到问题或有新想法，欢迎[提交反馈](https://github.com/codexiaoke/linetest/issues/new/choose)。提交代码前请阅读[贡献指南](CONTRIBUTING.md)并运行 `pnpm check:local`。涉及隐私或安全问题请走[安全报告渠道](.github/SECURITY.md)。

## 许可

Linetest 的自研代码、导演技能、模板及配套文档采用 [MIT 许可证](LICENSE)。允许修改、商用和闭源分发。分发软件副本或其中的实质性部分时，请保留版权声明和许可声明。

第三方依赖、模型和素材遵循各自的许可，详见[依赖说明](docs/ARCHITECTURE.md#七技术选型自研核心与开源协议边界)和[构图组件声明](apps/desktop/resources/composition/THIRD_PARTY_NOTICES.txt)。发布成片前，请核对所用素材、音乐和配音的授权范围。

MIT 许可不授予 Linetest 名称或标志的商标权。衍生版本可注明来源，请勿冒充官方发行版。
