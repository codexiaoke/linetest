<p align="center">
  <img src="apps/desktop/build/icon.png" width="84" height="84" alt="">
</p>

<h1 align="center">Linetest</h1>

<p align="center"><strong>If you can say it, you can make the video.</strong></p>

<div align="center">

[![Release](https://img.shields.io/github/v/release/codexiaoke/linetest?include_prereleases&label=release)](https://github.com/codexiaoke/linetest/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-lightgrey.svg)](#download)
[![Website](https://img.shields.io/badge/website-linetest.codexiaoke.com-111827.svg)](https://linetest.codexiaoke.com/)

**English** · [简体中文](README.zh-CN.md)

[Website](https://linetest.codexiaoke.com/) · [**Download**](#download) · [See the films](#see-the-films) · [Make your own](#make-your-own) · [Run from source](#run-from-source) · [Contribute](CONTRIBUTING.md) · [MIT](LICENSE)

</div>

Linetest is an open-source video editor for macOS and Windows. Connect Codex, Claude or your own model and describe the video you want. The AI director builds the visuals, voiceover, captions and music together. To change something, select that part of the timeline and say what you want.

https://github.com/user-attachments/assets/f0933bd2-01ce-40d9-89f8-9f63968cd143

One sentence makes a sunrise at sea. A second turns it orange and adds a flock of birds. This promo was made in Linetest too, with the interface redrawn as animation and the waiting shortened.

<img src=".github/assets/workbench.jpg" alt="The Linetest workbench. The chat on the right holds the request for a science short on why the sky is blue and the director's summary. The noon segment is selected, with a new request to add a gold dot gliding toward the lighthouse.">

This is a real project. The director went from a blank project to the exported film in 13 minutes. We then selected the noon segment and sent the request shown in the input box. Two minutes later it was done.

## See the films

The AI director made both in Linetest, from a blank project to the exported MP4. Nobody touched the timeline by hand. Click a poster to watch it on the website. Narration and captions are in Chinese, and the requests below are translated.

<p align="center">
  <a href="https://linetest.codexiaoke.com/#showcase"><img src=".github/assets/showcase/sky-blue.jpg" width="48%" alt="Why is the sky blue, and sunsets red?"></a>
  <a href="https://linetest.codexiaoke.com/#showcase"><img src=".github/assets/showcase/smartwatch.jpg" width="48%" alt="Smartwatch promo"></a>
</p>

**Why is the sky blue, and sunsets red?** · Explainer · 60 s · No footage, 1 request

> Make a science short of about 60 seconds: why is the sky blue, but sunsets red? It's for a general audience. Open with something that grabs people right away, use animation in the middle to show what happens as sunlight passes through the atmosphere, and end on one line people will remember. The default voice is fine. Export an MP4 when you're done.

**Smartwatch promo** · Your footage · 30 s · 8 stock clips, 3 requests

> Cut a smartwatch promo of about 30 seconds from this footage. Highlight three features: health tracking, message alerts and workout timing. Keep the pace upbeat, add voiceover, captions and music, and end on a catchy slogan. Export an MP4 when you're done.

The director here was Codex. Other agents and models will cut differently and take more or less time. Stock footage is from Mixkit.

## Download

**The desktop interface is currently in Simplified Chinese.** The [walkthrough](#make-your-own) pairs the on-screen labels with English instructions.

| Platform                  | Linetest 0.9.6 beta                             |
| ------------------------- | ----------------------------------------------- |
| macOS 13+ · Apple silicon | [Download DMG][mac]                             |
| Windows 10/11 · x64       | [Download installer][win] · [Portable ZIP][zip] |

These builds are unsigned. Check the [latest release][latest] for installation notes and known limitations. Single-window recording requires macOS 14+. Windows testing is still in progress.

## Make your own

**1. Connect your agent.** Open Settings → AI Director (`设置 → AI 导演`). Select an installed agent such as Codex or Claude, or choose **Linetest** to use your own API key with a listed provider or an OpenAI-compatible endpoint. Choose a model that accepts images if you want it to inspect frames.

**2. Make a film from one request.** Create a blank landscape project (`新建作品`). You don't need any footage. Send the director the first request above, or swap in your own topic. The director writes the script, builds the animation, adds voiceover and music, and exports an MP4.

**3. Select a shot and say one thing.** Click a clip on the timeline. A `已选中` (selected) chip appears above the input box, and your next message applies only to that clip.

> This part feels a bit static. Add an animation that follows the narration, and keep the length the same.

Changes take effect right away. Each one is logged in the chat and can be undone on its own. When you're happy, choose **Export MP4** (`导出 MP4`) in the top-right corner. The edit you get depends on your agent and model.

## What else can you cut?

| Start with           | Try asking                                                                    |
| -------------------- | ----------------------------------------------------------------------------- |
| An interview         | “Cut the false start in the second answer. Keep the pause at the end.”        |
| Travel footage       | “Cut to the beat, but let the last firework finish before fading out.”        |
| A product screenshot | “Zoom in on the search box, type ‘coffee’, then click the first result.”      |
| A finished lesson    | “Make a 30-second vertical cut. Keep the speaker and the equations in frame.” |

- **Point to the moment.** Reference a line of transcript, select a time range or mark a region in the preview.
- **Protect a shot.** Right-click a clip and choose `这段满意，定稿` to lock it against further edits.
- **Take it to another editor.** Export captions as SRT or VTT, or render just the overlays as a transparent ProRes 4444 movie.

Transcript-based edits need speech recognition (`设置 → 语音识别`). For generated narration, set up a voice separately under `设置 → 配音`.

## Where does my footage go?

Editing, rendering and export run on your computer. The project folder contains `linetest.json`, which records the timeline and media references. When backing up, keep the entire folder and any originals linked from elsewhere.

The built-in director sends your conversation and the frames it inspects to your chosen model provider. External agents follow their own settings and permissions. Cloud transcription sends audio, and cloud voice synthesis sends narration text. Providers may charge for usage.

## Run from source

Use [Node.js 24.15.0](.nvmrc) and [pnpm 10.33.3](package.json).

```sh
git clone https://github.com/codexiaoke/linetest.git
cd linetest
pnpm install --frozen-lockfile
pnpm dev
```

For media analysis and FFmpeg export, see the [development setup](CONTRIBUTING.md#local-development). The desktop downloads include the media tools.

## Contribute

**Did the agent cut the wrong moment?** [Share the prompt and a timestamp](https://github.com/codexiaoke/linetest/issues/new?template=editing_feedback.yml). A description of the cut you wanted is enough. Please keep private footage out of public issues.

The [desktop app](apps/desktop/src) connects to agents over ACP (Agent Client Protocol). Agents use MCP (Model Context Protocol) tools to inspect footage and propose edits. The [timeline engine](packages/core/src) handles timing, and the [scene renderer](packages/scene-runtime/src) draws the frames. You can also change how the director approaches a cut by editing its [skills](skills/linetest-director).

We welcome issues and pull requests in English or Chinese. See the [contributing guide](CONTRIBUTING.md) and [developer docs](docs/README.md) for translations, tests, architecture and extension APIs. Please [report security concerns privately](.github/SECURITY.md).

## License

Linetest’s original code, director skills, templates and documentation are [MIT licensed](LICENSE). You can modify, sell and redistribute them, including in closed-source products. Keep the copyright and permission notices with copies or substantial portions of the software.

[Third-party components](docs/architecture/OVERVIEW.md#第三方依赖与开源协议边界), [bundled models](apps/desktop/resources/composition/THIRD_PARTY_NOTICES.txt) and media retain their own terms. Check the rights to footage, music and voices before publishing. The license grants no trademark rights to the Linetest name or logo.

[latest]: https://github.com/codexiaoke/linetest/releases/latest
[mac]: https://github.com/codexiaoke/linetest/releases/download/v0.9.6/Linetest-0.9.6-arm64.dmg
[win]: https://github.com/codexiaoke/linetest/releases/download/v0.9.6/Linetest-0.9.6-win-x64.exe
[zip]: https://github.com/codexiaoke/linetest/releases/download/v0.9.6/Linetest-0.9.6-win-x64.zip
