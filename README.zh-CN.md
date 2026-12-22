<p align="center">
  <img src="apps/desktop/build/icon.png" width="84" height="84" alt="">
</p>

<h1 align="center">Linetest · 线拍</h1>

<p align="center"><strong>会说话，就会做视频。</strong></p>

<div align="center">

[![发行版](https://img.shields.io/github/v/release/codexiaoke/linetest?include_prereleases&label=release)](https://github.com/codexiaoke/linetest/releases/latest)
[![MIT 许可](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![支持平台](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-lightgrey.svg)](#下载桌面端)
[![官网](https://img.shields.io/badge/website-linetest.codexiaoke.com-111827.svg)](https://linetest.codexiaoke.com/)

[English](README.md) · **简体中文**

[官网](https://linetest.codexiaoke.com/) · [**下载桌面端**](#下载桌面端) · [看看成片](#看看成片) · [动手做一条](#动手做一条) · [从源码运行](#从源码运行) · [参与贡献](CONTRIBUTING.zh-CN.md) · [MIT 许可](LICENSE)

</div>

Linetest 是一款支持 macOS 和 Windows 的开源视频剪辑软件。接入 Codex、Claude 或你自己的模型，说出你想讲什么，AI 导演会把画面、旁白、字幕和配乐一起做好。想改哪里，就在时间轴上选中那一段，再说一句。

https://github.com/user-attachments/assets/daa3220d-b87f-4695-9693-e431eee658ae

说一句话，做出一段海上日出；再说一句，换成橘红色，加一群鸟。这支宣传片也是用 Linetest 做的，片中界面用动画重现，等待时间有压缩。

<img src=".github/assets/workbench.jpg" alt="Linetest 工作台。右侧对话里是做一条天空为什么是蓝色的科普片的原话和导演的完成说明，输入框选中了讲正午的那一段，正要让导演加一颗滑向灯塔的金色光点。">

这是一部真实作品。导演从空白作品做到导出用了 13 分钟。之后选中讲正午的一段，说了截图里那句话，2 分钟后改好。

## 看看成片

下面两条都由 AI 导演在 Linetest 里从空白作品做到导出 MP4，没人手动拖过时间轴。点海报去官网播放。

<p align="center">
  <a href="https://linetest.codexiaoke.com/#showcase"><img src=".github/assets/showcase/sky-blue.jpg" width="48%" alt="为什么天空是蓝的，夕阳却是红的"></a>
  <a href="https://linetest.codexiaoke.com/#showcase"><img src=".github/assets/showcase/smartwatch.jpg" width="48%" alt="一抬腕，就合拍：智能手表产品介绍"></a>
</p>

**为什么天空是蓝的，夕阳却是红的** · 原理讲解 · 60 秒 · 没给任何素材，说了 1 次

> 做一条 60 秒左右的科普短片：为什么天空是蓝色的，日落却是红色的？给普通人看。开场要一下子抓住人，中间用动画把阳光穿过大气时发生的事讲清楚，结尾给一句能记住的结论。配音用默认的就行，做完导出 MP4。

**一抬腕，就合拍** · 自带素材 · 30 秒 · 8 段实拍素材，说了 3 次

> 用这些素材剪一条 30 秒左右的智能手表产品介绍，突出三个卖点：健康监测、消息提醒、运动计时。节奏轻快，配旁白、字幕和音乐，结尾留一句好记的口号。做完导出 MP4。

导演用的是 Codex。换成别的智能体或模型，剪法和用时都会不同。实拍素材来自 Mixkit。

## 下载桌面端

当前桌面界面为简体中文。安装后可以照着[动手做一条](#动手做一条)试一试。

| 平台                   | Linetest 0.9.2 测试版                   |
| ---------------------- | --------------------------------------- |
| macOS 13+ · Apple 芯片 | [下载 DMG][mac]                         |
| Windows 10/11 · x64    | [下载安装程序][win] · [免安装 ZIP][zip] |

当前安装包尚未签名。首次启动说明和已知限制见[最新发行版][latest]。单窗口录屏需要 macOS 14 或更新版本，Windows 版仍在进行真机验证。

## 动手做一条

**1. 选一个 AI 导演。** 打开「设置 → AI 导演」。已经在用 Codex、Claude 等本机智能体，可以直接选择对应通道。也可以选「Linetest」，填入自己的模型 API 密钥，接入列表里的厂商或自定义 OpenAI 兼容接口。希望导演能看图或检查画面时，请选支持图片输入的模型。

**2. 一句话做一条。** 新建一个空白横屏作品，不用导入素材，把上面第一条的原话发给导演，或者换成你自己的题目。导演会自己写稿、做动画、配音和配乐，做完导出 MP4。

**3. 选中一段，再说一句。** 在时间轴上点一个片段，输入框上方会出现「已选中」，下一句话只改这一段。

> 这一段画面有点静，加一个跟着旁白走的动画，时长不变。

改动会直接生效，每一处都记在对话里，可以单独撤销。满意了就点右上角「导出 MP4」。实际剪法取决于你使用的智能体和模型。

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

欢迎用中文或英文提交 Issue 和 PR。翻译、测试、架构与扩展文档请看[贡献指南](CONTRIBUTING.zh-CN.md)和[开发者文档中心](docs/README.md)。涉及安全或隐私的问题请[私下报告](.github/SECURITY.md#报告安全问题)。

## 许可

Linetest 的自研代码、导演技能、模板及配套文档采用 [MIT 许可证](LICENSE)。允许修改、商用和闭源分发。分发软件副本或其中的实质性部分时，请保留版权声明和许可声明。

[第三方依赖](docs/architecture/OVERVIEW.md#第三方依赖与开源协议边界)、[随包模型](apps/desktop/resources/composition/THIRD_PARTY_NOTICES.txt)和素材遵循各自的许可。发布成片前，请核对素材、音乐和配音的授权范围。MIT 许可不授予 Linetest 名称或标志的商标权。

[latest]: https://github.com/codexiaoke/linetest/releases/latest
[mac]: https://github.com/codexiaoke/linetest/releases/download/v0.9.2/Linetest-0.9.2-arm64.dmg
[win]: https://github.com/codexiaoke/linetest/releases/download/v0.9.2/Linetest-0.9.2-win-x64.exe
[zip]: https://github.com/codexiaoke/linetest/releases/download/v0.9.2/Linetest-0.9.2-win-x64.zip
