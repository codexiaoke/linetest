# Contributing to Linetest

English · [简体中文](CONTRIBUTING.zh-CN.md) · [Project overview](README.md)

We welcome issues and pull requests in English or Chinese. Please follow the [code of conduct](.github/CODE_OF_CONDUCT.md). Remove credentials, private paths and client content from screenshots and logs.

## Share an example

| What happened?                                                                                          | What helps most                                                    |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [Something broke](https://github.com/codexiaoke/linetest/issues/new?template=bug_report.yml)            | OS, app version, shortest steps to reproduce and the error message |
| [The edit felt wrong](https://github.com/codexiaoke/linetest/issues/new?template=editing_feedback.yml)  | Agent, model, prompt, timestamp and the cut you wanted             |
| [A workflow is missing](https://github.com/codexiaoke/linetest/issues/new?template=feature_request.yml) | The task, your workaround and what a good result would look like   |
| [Security or privacy issue](.github/SECURITY.md)                                                        | Use a private channel before sharing any details                   |

For editing feedback, a single sentence can help. For example, “At 00:27 the cut shows the firework going up, then cuts away before it bursts.” You can also reproduce an issue with the [coffee images](docs/examples/coffee/en) instead of sharing your footage.

## Improve a translation

The desktop UI and most engineering notes are in Simplified Chinese. Keep the Chinese button text next to translations so readers can find the controls. If you change setup steps, links or examples, update both [English](README.md) and [Simplified Chinese](README.zh-CN.md) where applicable.

To add another language, start from `README.md`, name the file `README.<language-tag>.md` and link the editions to each other. Check the section links in the rendered Markdown. A correction to a single sentence is welcome too.

## Local development

Follow [Run from source](README.md#run-from-source). Use temporary project folders and synthetic data. Set `LINETEST_CONFIG_DIR` to a temporary directory for desktop testing to keep your normal configuration separate.

- Media analysis and FFmpeg export require an LGPL build of `ffmpeg` and `ffprobe` that passes the app’s license checks. On Apple silicon, run `pnpm build:ffmpeg`. For an existing compatible build, set the FFmpeg path in Settings → General (`设置 → 通用`).
- Platform-specific guides in Chinese cover [single-window recording on macOS](native/mac-capture/README.md) and [Windows packaging](docs/RELEASING.md).

| Area                      | Where to start                                                                                                                                                                                      |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shot selection and pacing | [Director skills](skills/linetest-director/README.md) · [Vlog example](skills/linetest-director/vlog/SKILL.md)                                                                                      |
| Desktop and AI agents     | [Workbench](apps/desktop/src/renderer/pages/workbench) · [Agent connection](apps/desktop/src/main/agent/acp/acp-host.ts) · [Edit history](apps/desktop/src/main/domains/work/cards/card-history.ts) |
| Editing and animation     | [Timeline](packages/core/src) · [Scene renderer](packages/scene-runtime/src)                                                                                                                        |
| Tools and integrations    | [Shared contracts](packages/contracts/src) · [Plugin SDK](packages/plugin-sdk/src) · [Extension guide](docs/extending/GETTING-STARTED.md)                                                           |

The desktop main process owns the project state. Agents propose edits through tools. Preserve the review step and clip locks. Keep the timeline engine independent of the UI and make sure rendering the same frame twice gives the same result. See the [developer docs](docs/README.md), [architecture overview](docs/architecture/OVERVIEW.md), [coding standards](docs/standards/CODING-STANDARDS.md) and [testing standards](docs/standards/TESTING-STANDARDS.md) in Chinese.

## Before opening a pull request

1. Keep each PR focused. Discuss new dependencies or architectural changes in an issue first. Include a regression test for bug fixes.
2. Start with relevant tests. For example, run `pnpm exec vitest run packages/core/tests` for the timeline engine. Then run `pnpm check:local` at the repository root.
3. For changes to director skills, editing flows or output quality, test through the desktop app with a real agent. Record the prompt, proposed edits and what you saw and heard in the exported video. If you only ran unit tests or used a mock, say so.
4. Use the [PR template](.github/pull_request_template.md) to explain what changed, how you checked it and what remains untested.

### Commit messages and PR titles

PRs are **squash-merged** into `main` using the PR title as the final commit message. Both commit messages and PR titles must follow [Conventional Commits](https://www.conventionalcommits.org/):

```text
<type>(<scope>): <subject>
```

- **Allowed types**: `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `style`, `revert` (append `!` before `:` for breaking changes, e.g. `feat(contracts)!: ...`).
- **Recommended scopes** (optional): `desktop`, `core`, `scene`, `contracts`, `plugin-sdk`, `director`, `skills`, `audio`, `speech`, `asr`, `export`, `docs`, `release`, `deps`.
- **Language & style**: Write commit messages (subject and body) and PR titles in English only. The checker rejects Chinese, Japanese and Korean characters and full-width punctuation. Do not credit AI tools: no `Co-Authored-By: Claude/Codex/...` trailers or "Generated with" footers. Keep the subject concise, skip trailing periods and avoid vague placeholders such as `wip` or `update`.
- **Checks**: `pnpm install` configures the local [commit-msg hook](.githooks/commit-msg) automatically (or run `pnpm hooks:install`). GitHub Actions also validates every PR title with the same [validator](scripts/check-commit-msg.mjs).

You keep copyright in your contributions. Only submit original work you can license under [MIT](LICENSE). For third-party material, identify its source and license and retain the required notices.
