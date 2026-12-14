# 参与 Linetest 开发

欢迎从一个具体问题开始。请遵守[社区行为准则](.github/CODE_OF_CONDUCT.md)，只分享可公开的测试素材，移除日志和截图中的密钥、私人路径及客户内容。

## 选择反馈入口

| 遇到的情况                                                                                        | 最有帮助的信息                               |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| [软件故障](https://github.com/codexiaoke/linetest/issues/new?template=bug_report.yml)             | 系统、版本、最短复现步骤和实际报错           |
| [剪辑效果不理想](https://github.com/codexiaoke/linetest/issues/new?template=editing_feedback.yml) | 导演通道和模型、原话、具体时间点、希望怎样改 |
| [功能建议](https://github.com/codexiaoke/linetest/issues/new?template=feature_request.yml)        | 想完成的任务、现有做法和预期结果             |
| [安全或隐私问题](.github/SECURITY.md)                                                             | 请先确认私下报告渠道，不要公开细节           |

## 本地开发

按[从源码运行](README.md#从源码运行)启动应用。修改时可以先跑相关测试，例如单独检查剪辑引擎。

```sh
pnpm exec vitest run packages/core/tests
```

测试请使用临时目录和合成数据。改动导演技能、剪辑流程或成片效果时，请记录实际使用的导演、输入、修改卡和成片检查结果。只验证了单元测试或模拟界面时，请说明尚未验证真实导演的表现。

## 提交改动

1. 阅读[代码规范](docs/CODING-STANDARDS.md)。涉及架构调整或新增依赖时，建议先开 Issue 讨论。
2. 每个 PR 聚焦一个问题。修复缺陷时请补充能复现问题的测试。
3. 在根目录运行 `pnpm check:local`，按 [PR 模板](.github/pull_request_template.md)说明改动原因、验证结果和未覆盖的场景。

提交贡献时，请确认你有权按项目的 [MIT 许可证](LICENSE) 提供原创内容。你保留自己贡献的版权。引入第三方内容时，请注明来源和许可并保留原有声明。
