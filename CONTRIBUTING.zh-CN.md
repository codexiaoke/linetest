# 参与 Linetest 开发

[English](CONTRIBUTING.md) · 简体中文 · [返回项目首页](README.zh-CN.md)

欢迎用中文或英文提交 Issue 和 PR。请遵守[社区行为准则](.github/CODE_OF_CONDUCT.md#社区行为准则)，移除截图和日志中的密钥、私人路径及客户内容。

## 选择反馈入口

| 遇到的情况                                                                                        | 最有帮助的信息                               |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| [软件故障](https://github.com/codexiaoke/linetest/issues/new?template=bug_report.yml)             | 系统、版本、最短复现步骤和实际报错           |
| [剪辑效果不理想](https://github.com/codexiaoke/linetest/issues/new?template=editing_feedback.yml) | 导演通道和模型、原话、具体时间点、希望怎样改 |
| [功能建议](https://github.com/codexiaoke/linetest/issues/new?template=feature_request.yml)        | 想完成的任务、现有做法和预期结果             |
| [安全或隐私问题](.github/SECURITY.md#报告安全问题)                                                | 请先确认私下报告渠道，不要公开细节           |

剪辑反馈可以只写一句话，比如“00:27 烟花刚升空就切走了，我想看到它绽开”。也可以使用[咖啡图解](docs/examples/coffee/zh-CN)复现问题，避免公开私人素材。

## 改进翻译

桌面界面和多数技术文档目前使用简体中文。翻译操作步骤时，请在译文旁保留界面上的中文按钮名称，方便读者找到。修改安装步骤、链接或示例时，请同步核对[英文首页](README.md)和[中文首页](README.zh-CN.md)。

新增语言时，可以从 `README.md` 开始，文件命名为 `README.<语言标签>.md`，在各语言版本之间加上互相切换的链接。预览时请检查章节跳转。只改一句不准确的译文也很欢迎。

## 本地开发

按[从源码运行](README.zh-CN.md#从源码运行)准备开发环境。测试请使用临时作品目录和合成数据。测试桌面端时，把 `LINETEST_CONFIG_DIR` 指向临时目录，隔离日常使用的配置。

- 素材分析和 FFmpeg 导出需要通过应用许可检查的 LGPL 版 `ffmpeg` 和 `ffprobe`。Apple 芯片的 Mac 可运行 `pnpm build:ffmpeg`。已有兼容版本时，在「设置 → 通用」指定 FFmpeg 路径。
- 平台相关说明见 [macOS 单窗口录屏构建](native/mac-capture/README.md)和 [Windows 打包流程](docs/RELEASING.md)。

| 想做什么               | 从哪里看起                                                                                                                                                                             |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 改进选镜与节奏         | [导演技能](skills/linetest-director/README.md) · [旅行剪辑示例](skills/linetest-director/vlog/SKILL.md)                                                                                |
| 修改工作台或接入智能体 | [工作台](apps/desktop/src/renderer/pages/workbench) · [智能体连接](apps/desktop/src/main/agent/acp/acp-host.ts) · [修改历史](apps/desktop/src/main/domains/work/cards/card-history.ts) |
| 研究剪辑与动画         | [时间轴引擎](packages/core/src) · [场景渲染](packages/scene-runtime/src)                                                                                                               |
| 扩展工具、素材源和服务 | [公共协议](packages/contracts/src) · [插件接口](packages/plugin-sdk/src) · [扩展入门](docs/extending/GETTING-STARTED.md)                                                               |

作品状态由桌面端主进程统一管理。智能体通过工具提出修改，请保留审阅流程和定稿锁。时间轴引擎与界面保持独立，同一帧反复渲染应得到相同结果。详见[开发者文档中心](docs/README.md)、[系统架构总览](docs/architecture/OVERVIEW.md)、[代码规范](docs/standards/CODING-STANDARDS.md)和[测试规范](docs/standards/TESTING-STANDARDS.md)。

## 提交改动

1. 每个 PR 聚焦一个问题。涉及新增依赖或架构调整时，请先开 Issue 讨论。修复缺陷时补充能复现问题的测试。
2. 先跑相关测试，例如修改时间轴引擎时运行 `pnpm exec vitest run packages/core/tests`。再在仓库根目录运行 `pnpm check:local`。
3. 改动导演技能、剪辑流程或成片效果时，请通过桌面端接入真实导演，记录输入、修改卡和导出成片的视听检查结果。只跑了单元测试或使用了模拟数据时，请如实说明。
4. 按 [PR 模板](.github/pull_request_template.md)说明修改原因、验证结果和未覆盖的场景。

### 提交信息与 PR 标题规范

PR 统一通过 **Squash and Merge** 合入 `main`，并使用 PR 标题作为最终提交记录。本地提交信息与 PR 标题均须遵循 [Conventional Commits](https://www.conventionalcommits.org/)：

```text
<type>(<scope>): <subject>
```

- **允许类型**：`feat`、`fix`、`docs`、`refactor`、`perf`、`test`、`build`、`ci`、`chore`、`style`、`revert`（破坏性变更在冒号前加 `!`，如 `feat(contracts)!: ...`）。
- **推荐作用域（可选）**：`desktop`、`core`、`scene`、`contracts`、`plugin-sdk`、`director`、`skills`、`audio`、`speech`、`asr`、`export`、`docs`、`release`、`deps`。
- **语言与写法**：提交信息（标题和正文）与 PR 标题必须全部用英文，出现中文、日文、韩文字符或全角标点会被拦下；不要署 AI 工具的名，不加 `Co-Authored-By: Claude/Codex` 等署名行或「Generated with」落款；请使用半角冒号加空格（`: `），末尾不加句号，避免 `wip`、`update` 等笼统占位词。
- **自动检查**：执行 `pnpm install` 会自动启用本地 [commit-msg 钩子](.githooks/commit-msg)（也可手动运行 `pnpm hooks:install`）；GitHub Actions 会使用同一份[校验脚本](scripts/check-commit-msg.mjs)检查每个 PR 的标题。

你保留自己贡献的版权。提交原创内容时，请确认你有权按项目的 [MIT 许可证](LICENSE) 授权。引入第三方内容时，请注明来源和许可并保留原有声明。
