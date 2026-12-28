# ActRig 本地快照

`actrig-0.5.0.tgz` 来自自研 ActRig 的 `4f8665a3efb1ce5dead5166041aec8e74de4d943`，由该项目构建后执行 `npm pack` 生成。通过本地文件依赖安装，完整性由 pnpm 锁文件校验，无需开发者电脑上的兄弟目录。

动作数据位于 `src/motion/actrig-motions.json`，取自 actrig-demo 的 `64090d4`，包含 dist/motions 中除全套训练外的单项动作以及 examples/过顶舒展.json。另从同一项目的 `001719c` 引入「起跳封盖·重心版」「腾空转体·重心版」。更新预设时保留旧名称对应的原始轨道，新版动作另取名。

此快照用于本地联调。对外分发前需确认库与动作数据的授权，正式包上线后可切换到对应的固定 npm 版本。
