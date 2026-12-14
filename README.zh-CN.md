<p align="center">
  <img src="apps/desktop/build/icon.png" width="84" height="84" alt="">
</p>

<h1 align="center">Linetest · 线拍</h1>

<p align="center"><strong>说出你想怎么剪，先试看，再决定。</strong></p>

<div align="center">

[![发行版](https://img.shields.io/github/v/release/codexiaoke/linetest-releases?include_prereleases&label=release)](https://github.com/codexiaoke/linetest-releases/releases/latest)
[![MIT 许可](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![支持平台](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-lightgrey.svg)](#下载桌面端)
[![官网](https://img.shields.io/badge/website-linetest.codexiaoke.com-111827.svg)](https://linetest.codexiaoke.com/)

[English](README.md) · **简体中文**

[官网](https://linetest.codexiaoke.com/) · [**下载桌面端**](#下载桌面端) · [动手剪一条](#动手剪一条) · [从源码运行](#从源码运行) · [参与贡献](CONTRIBUTING.zh-CN.md) · [MIT 许可](LICENSE)

</div>

Linetest 是一款支持 macOS 和 Windows 的开源视频剪辑软件。接入 Codex、Claude 或你自己的模型，选中时间轴上的片段，就能直接告诉 AI 导演你想改哪里。

> “音乐轻一点，旁白和画面保持不变。”

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/workbench-dark.png">
  <img src=".github/assets/workbench-light.png" alt="Linetest 正在剪一条手冲咖啡科普短片。左侧是四张图解，中间是预览和多轨时间轴，右侧有一张将配乐调低 3 分贝的待审修改卡。">
</picture>

右侧的修改卡建议把配乐调低 **3 分贝**。点「试看」，听听人声和音乐叠在一起的效果。喜欢就接受，觉得原来更好就拒绝。截图中的时间轴和对话为演示数据。

## 下载桌面端

当前桌面界面为简体中文。安装后可以直接用下面的[四张图试剪](#动手剪一条)。

| 平台                   | Linetest 0.3.0 测试版                   |
| ---------------------- | --------------------------------------- |
| macOS 13+ · Apple 芯片 | [下载 DMG][mac]                         |
| Windows 10/11 · x64    | [下载安装程序][win] · [免安装 ZIP][zip] |

当前安装包尚未签名。首次启动说明和已知限制见[最新发行版][latest]。单窗口录屏需要 macOS 14 或更新版本，Windows 版仍在进行真机验证。

## 动手剪一条

**1. 选一个 AI 导演。** 打开「设置 → AI 导演」。已经在用 Codex、Claude 等本机智能体，可以直接选择对应通道。也可以选「Linetest」，填入自己的模型 API 密钥，接入列表里的厂商或自定义 OpenAI 兼容接口。希望导演能看图或检查画面时，请选支持图片输入的模型。

**2. 用四张图剪一版。** 保存下面这组[咖啡图解](docs/examples/coffee/zh-CN)。新建作品，把四张图一起拖进去，在右侧对话框选「逐项审批」，把这段话发给导演。

<p align="center">
  <a href="docs/examples/coffee/zh-CN/01-coffee.jpg?raw=true"><img src="docs/examples/coffee/zh-CN/01-coffee.jpg" width="24%" alt="01 · 手冲咖啡为什么要先闷蒸"></a>
  <a href="docs/examples/coffee/zh-CN/02-bubbles.jpg?raw=true"><img src="docs/examples/coffee/zh-CN/02-bubbles.jpg" width="24%" alt="02 · 咖啡粉释放二氧化碳"></a>
  <a href="docs/examples/coffee/zh-CN/03-pour.jpg?raw=true"><img src="docs/examples/coffee/zh-CN/03-pour.jpg" width="24%" alt="03 · 直接注水和先闷蒸的对比"></a>
  <a href="docs/examples/coffee/zh-CN/04-recipe.jpg?raw=true"><img src="docs/examples/coffee/zh-CN/04-recipe.jpg" width="24%" alt="04 · 闷蒸用量和时间"></a>
</p>

> 按文件名顺序把四张图剪成一条 16 秒的横屏短片，每张图停留 4 秒。配一段轻一点的纯音乐，先不加旁白。

**3. 只改一个镜头。** 先「试看」，满意后点「接受」。在时间轴上选中第三个片段，导演会收到你选中的画面，这次只要说一句话。

> 这段对比慢慢推近一点，左右两个滤杯都要留在画面里，时长不变。

再试看一遍。想保留原来的镜头就点「拒绝」，喜欢新版就接受，点右上角「导出 MP4」。这四张[图解](website/js/stage-canvas.js)是练习素材，实际剪法取决于你使用的智能体和模型。

## 还能怎么剪

| 你手上的素材 | 可以直接对导演说                                         |
| ------------ | -------------------------------------------------------- |
| 访谈录像     | “第二个回答开头那次说错的删掉，回答完之后的停顿留着。”   |
| 旅行视频     | “前面跟着节拍切镜，最后一朵烟花放完整再淡出。”           |
| 产品截图     | “镜头推近搜索框，输入‘咖啡’，点开第一条结果。”           |
| 录好的课程   | “剪一版 30 秒的竖屏精华，讲师和黑板上的公式都要看得见。” |

- **指给导演看。** 引用一句台词、在时间轴上选一段时间，或在预览里框出一块画面。
- **锁住满意的镜头。** 右键点击片段，选择「这段满意，定稿」，后续修改就不会动到它。
- **交给其他剪辑软件。** 单独导出 SRT / VTT 字幕，或带透明通道的 ProRes 4444 包装层。

按台词剪辑需要先在「设置 → 语音识别」接入转写服务。想让导演念稿，在「设置 → 配音」里选音色。

## 素材会发到哪里

剪辑、渲染和导出都在本机完成。作品文件夹里的 `linetest.json` 记录时间轴和素材引用。备份时请保留整个作品文件夹，以及从其他位置引用的原始素材。

使用内置导演时，对话和导演查看的画面会发给你选择的模型厂商。外部智能体按各自的设置和权限运行。云端识别会发送音频，云端配音会发送旁白文本。这些服务可能另行计费。

## 从源码运行

准备好 [Node.js 24.15.0](.nvmrc) 和 [pnpm 10.33.3](package.json)，在终端运行以下命令。

```sh
git clone https://github.com/codexiaoke/linetest.git
cd linetest
pnpm install --frozen-lockfile
pnpm dev
```

开发环境的素材分析和 FFmpeg 导出需要额外配置，详见[本地开发](CONTRIBUTING.zh-CN.md#本地开发)。桌面安装包已附带媒体处理工具。

## 参与贡献

**导演把最想留的那一秒剪掉了？** 欢迎[告诉我们当时的原话和时间点](https://github.com/codexiaoke/linetest/issues/new?template=editing_feedback.yml)。写清楚你想保留哪一段就有帮助，请不要公开私人素材。

[桌面端](apps/desktop/src)通过 ACP 协议连接智能体。智能体调用 MCP 工具查看素材、提出修改，[时间轴引擎](packages/core/src)负责编排时间，[场景渲染器](packages/scene-runtime/src)逐帧绘制画面。想改进导演的选镜和节奏，也可以从[导演技能](skills/linetest-director/README.md)入手。

欢迎用中文或英文提交 Issue 和 PR。翻译、测试和代码目录请看[贡献指南](CONTRIBUTING.zh-CN.md)。涉及安全或隐私的问题请[私下报告](.github/SECURITY.md#报告安全问题)。

## 许可

Linetest 的自研代码、导演技能、模板及配套文档采用 [MIT 许可证](LICENSE)。允许修改、商用和闭源分发。分发软件副本或其中的实质性部分时，请保留版权声明和许可声明。

[第三方依赖](docs/ARCHITECTURE.md#七技术选型自研核心与开源协议边界)、[随包模型](apps/desktop/resources/composition/THIRD_PARTY_NOTICES.txt)和素材遵循各自的许可。发布成片前，请核对素材、音乐和配音的授权范围。MIT 许可不授予 Linetest 名称或标志的商标权。

[latest]: https://github.com/codexiaoke/linetest-releases/releases/latest
[mac]: https://github.com/codexiaoke/linetest-releases/releases/download/v0.3.0/Linetest-0.3.0-arm64.dmg
[win]: https://github.com/codexiaoke/linetest-releases/releases/download/v0.3.0/Linetest-0.3.0-win-x64.exe
[zip]: https://github.com/codexiaoke/linetest-releases/releases/download/v0.3.0/Linetest-0.3.0-win-x64.zip
