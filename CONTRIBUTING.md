# 参与 Linetest 开发

反馈问题时，请说明操作系统、Linetest 版本、复现步骤、预期效果和实际结果。请用可公开的测试素材复现，移除日志和截图中的密钥、私人路径及客户内容。

## 本地运行

使用 [.nvmrc](.nvmrc) 指定的 Node.js 版本和 [package.json](package.json) 指定的 pnpm 版本，在仓库根目录执行

```sh
pnpm install --frozen-lockfile
pnpm dev
```

## 提交改动

1. 阅读[代码规范](docs/CODING-STANDARDS.md)。涉及架构调整或新增依赖时，建议先开 Issue 讨论。
2. 每个 PR 聚焦一个问题。修复缺陷时请补充能复现问题的测试，使用临时目录和合成数据。
3. 运行 `pnpm check:local`，在 PR 中说明改动原因、验证结果和未覆盖的场景。

提交贡献时，请确认你有权按项目的 [MIT 许可证](LICENSE) 提供原创内容。你保留自己贡献的版权。引入第三方内容时，请注明来源和许可并保留原有声明。
