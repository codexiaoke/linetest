<p align="center">
  <img src="apps/desktop/build/icon.png" width="84" height="84" alt="">
</p>

<h1 align="center">Linetest</h1>

<p align="center"><strong>Edit video in plain language. Preview the cut before you commit to it.</strong></p>

<div align="center">

[![Release](https://img.shields.io/github/v/release/codexiaoke/linetest?include_prereleases&label=release)](https://github.com/codexiaoke/linetest/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-lightgrey.svg)](#download)
[![Website](https://img.shields.io/badge/website-linetest.codexiaoke.com-111827.svg)](https://linetest.codexiaoke.com/)

**English** · [简体中文](README.zh-CN.md)

[Website](https://linetest.codexiaoke.com/) · [**Download**](#download) · [Try an edit](#try-an-edit) · [Run from source](#run-from-source) · [Contribute](CONTRIBUTING.md) · [MIT](LICENSE)

</div>

Linetest is an open-source video editor for macOS and Windows. Connect Codex, Claude or your own model, select a clip on the timeline and tell the agent what to change.

> “Turn the music down a little. Keep the voiceover and visuals exactly as they are.”

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/workbench-dark.png">
  <img src=".github/assets/workbench-light.png" alt="Linetest editing a coffee explainer. Four images sit on the left, the preview and multitrack timeline in the middle, and a proposed music level change on the right.">
</picture>

The card on the right proposes lowering the music by **3 dB**. Hit **Preview** to hear it against the narration, then **Accept** or **Reject**. This screenshot uses a sample timeline and a simulated conversation.

## Download

**The desktop interface is currently in Simplified Chinese.** The [walkthrough](#try-an-edit) pairs the on-screen labels with English instructions.

| Platform                  | Linetest 0.6.0 beta                             |
| ------------------------- | ----------------------------------------------- |
| macOS 13+ · Apple silicon | [Download DMG][mac]                             |
| Windows 10/11 · x64       | [Download installer][win] · [Portable ZIP][zip] |

These builds are unsigned. Check the [latest release][latest] for installation notes and known limitations. Single-window recording requires macOS 14+. Windows testing is still in progress.

## Try an edit

**1. Connect your agent.** Open Settings → AI Director (`设置 → AI 导演`). Select an installed agent such as Codex or Claude, or choose **Linetest** to use your own API key with a listed provider or an OpenAI-compatible endpoint. Choose a model that accepts images if you want it to inspect frames.

**2. Make a first cut.** Save the four [coffee illustrations](docs/examples/coffee/en) below. Create a project (`新建作品`), drag in the images, select **Review each edit** (`逐项审批`) in the chat panel and send this request.

<p align="center">
  <a href="docs/examples/coffee/en/01-coffee.jpg?raw=true"><img src="docs/examples/coffee/en/01-coffee.jpg" width="24%" alt="01 · Why bloom pour-over coffee?"></a>
  <a href="docs/examples/coffee/en/02-bubbles.jpg?raw=true"><img src="docs/examples/coffee/en/02-bubbles.jpg" width="24%" alt="02 · Carbon dioxide escapes from the grounds"></a>
  <a href="docs/examples/coffee/en/03-pour.jpg?raw=true"><img src="docs/examples/coffee/en/03-pour.jpg" width="24%" alt="03 · Pouring immediately vs. blooming first"></a>
  <a href="docs/examples/coffee/en/04-recipe.jpg?raw=true"><img src="docs/examples/coffee/en/04-recipe.jpg" width="24%" alt="04 · A 30-second bloom recipe"></a>
</p>

> Make a 16-second landscape video from these four images in filename order. Give each one four seconds. Add quiet instrumental music, with no voiceover.

**3. Change just one shot.** Preview (`试看`) and accept (`接受`) the first cut. Select the third clip on the timeline. Linetest attaches your selection to the next message.

> Give this comparison a slow push-in. Keep both filters in frame and leave the timing alone.

Preview it again. Reject (`拒绝`) the change to keep the original shot, or accept it and choose **Export MP4** (`导出 MP4`). The [illustrations](website/js/stage-canvas.js) are sample inputs. The edit you get depends on your agent and model.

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
[mac]: https://github.com/codexiaoke/linetest/releases/download/v0.6.0/Linetest-0.6.0-arm64.dmg
[win]: https://github.com/codexiaoke/linetest/releases/download/v0.6.0/Linetest-0.6.0-win-x64.exe
[zip]: https://github.com/codexiaoke/linetest/releases/download/v0.6.0/Linetest-0.6.0-win-x64.zip
