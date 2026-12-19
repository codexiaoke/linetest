# Linetest 开发者文档中心

成片内置字体采用 SIL Open Font License 1.1。见[七款字体的来源、版本、SHA-256 与许可原文](../apps/desktop/resources/fonts/FONT_NOTICES.txt)。构建时运行 `node scripts/fonts/verify-fonts.mjs` 核验。

本文档体系按 **Diátaxis** 架构组织（教程 Tutorials / 操作指南 How-to / 技术参考 Reference / 架构解释 Explanation），服务于核心贡献者、外部扩展开发者与发行维护者。

> 产品需求唯一依据见 [产品规格书（PRODUCT-SPEC.md）](PRODUCT-SPEC.md)；协作红线与 AI 开发约定见仓库根目录 [AGENTS.md](../AGENTS.md)。

---

## 按角色快速入口

| 角色 | 推荐阅读顺序 |
|---|---|
| **新贡献者** | [参与贡献指南](../CONTRIBUTING.zh-CN.md) → [系统架构总览](architecture/OVERVIEW.md) → [代码规范与机械门禁](standards/CODING-STANDARDS.md) → [测试规范](standards/TESTING-STANDARDS.md) |
| **核心引擎与桌面端工程师** | [模块地图](architecture/MODULE-MAP.md) → [核心架构不变量](architecture/INVARIANTS.md) → [架构决策记录（ADR）](architecture/adr/TEMPLATE.md) → [IPC 与导演工具协议](protocols/IPC-AND-TOOLS.md) |
| **外部扩展开发者** | [10 分钟构建第一个扩展](extending/GETTING-STARTED.md) → [Plugin SDK 契约参考](extending/PLUGIN-SDK.md) → [可运行示例插件](extending/examples/sample-plugin/README.md) → [导演技能扩展](extending/DIRECTOR-SKILLS.md) |
| **维护者与发布工程师** | [代码评审清单](standards/CODE-REVIEW-CHECKLIST.md) → [双平台打包与发布流程](RELEASING.md) → [第三方依赖与开源协议边界](architecture/OVERVIEW.md#第三方依赖与开源协议边界) |

---

## 文档全景目录（Diátaxis）

### 1. 架构与设计解释（Explanation）

- [architecture/OVERVIEW.md](architecture/OVERVIEW.md) — 进程拓扑、共享包单向依赖、主进程五层架构、渲染层四层 FSD、双导渲染管线、内置导演与第三方开源协议边界
- [architecture/MODULE-MAP.md](architecture/MODULE-MAP.md) — 全仓目录树与各模块职责归属表（涵盖 4 个共享包、桌面端 5 个进程目录、导演技能包、原生采集与构建脚本）
- [architecture/INVARIANTS.md](architecture/INVARIANTS.md) — 8 条不可破坏的核心系统不变量及其静态/测试守卫
- **架构决策记录（MADR 3.0）**：
  - [ADR 模板](architecture/adr/TEMPLATE.md)
  - [ADR-0001：整数 60,000 Tick 有理数时间基](architecture/adr/0001-integer-tick-timebase.md)
  - [ADR-0002：纯帧确定性画面运行时（prepare + evalFrame）](architecture/adr/0002-deterministic-frame-runtime.md)
  - [ADR-0003：Electron 主进程唯一状态源](architecture/adr/0003-main-process-single-state-owner.md)
  - [ADR-0004：主进程五层单向依赖与子域公开桶](architecture/adr/0004-main-five-layer-and-domain-barrels.md)
  - [ADR-0005：Plugin SDK 声明式清单、生命周期与 API 表面快照门禁](architecture/adr/0005-plugin-sdk-manifest-and-api-surface-gate.md)
  - [ADR-0006：纯 LGPL 随包 FFmpeg 与开源许可红线](architecture/adr/0006-lgpl-ffmpeg-and-license-boundary.md)
  - [ADR-0007：对话主导编辑、修改卡投影与按卡撤销](architecture/adr/0007-conversation-first-review-cards.md)

### 2. 编码、测试与评审规范（Reference & How-to）

- [standards/CODING-STANDARDS.md](standards/CODING-STANDARDS.md) — 职责划分、命名约定、中文注释准则、严格 TypeScript、双主题隔离与**全套机械门禁阈值表**
- [standards/TESTING-STANDARDS.md](standards/TESTING-STANDARDS.md) — 测试目录归属、配置隔离、合成夹具、真实 Electron / FFmpeg 验收口径与诚实汇报原则
- [standards/CODE-REVIEW-CHECKLIST.md](standards/CODE-REVIEW-CHECKLIST.md) — PR 合入前的 5 维评审检查表（边界、安全、确定性、扩展契约、验证）

### 3. 开发者扩展指南（Tutorials & How-to）

- [extending/GETTING-STARTED.md](extending/GETTING-STARTED.md) — 从零构建、校验并测试一个 Linetest 扩展插件（教程）
- [extending/PLUGIN-SDK.md](extending/PLUGIN-SDK.md) — `@linetest/plugin-sdk` 完整参考（四大槽位、清单 Schema、权限与激活事件、上下文隔离、错误码与 SemVer 兼容策略）
- [extending/SCENE-TEMPLATES-PACKS.md](extending/SCENE-TEMPLATES-PACKS.md) — 编写确定性场景模板（`*.tpl.js`）与扩展原语包（`ScenePackPlugin` / `pack_widget`）
- [extending/DIRECTOR-SKILLS.md](extending/DIRECTOR-SKILLS.md) — 编写与覆盖导演技能（`<configDir>/skills/linetest-director/`）与参考资料
- [extending/SPEECH-PROVIDERS.md](extending/SPEECH-PROVIDERS.md) — 接入新的配音驱动（`SPEECH_PROVIDERS`）与外部语音识别服务
- [extending/examples/sample-plugin/README.md](extending/examples/sample-plugin/README.md) — 随仓库 `pnpm check:local` 持续编译与测试的最小标准插件示例

### 4. 协议与运维参考（Reference）

- [protocols/IPC-AND-TOOLS.md](protocols/IPC-AND-TOOLS.md) — Preload 安全桥、只读媒体协议 `linetest-media://` 与 15 个核心导演 MCP 工具契约总览
- [protocols/ASR-MCP-PROTOCOL.md](protocols/ASR-MCP-PROTOCOL.md) — 本地语音识别协议 `linetest-asr/1`
- [protocols/UI-REPLICA.md](protocols/UI-REPLICA.md) — 界面复刻与创意舞台 `html` 运行时协议
- [PRODUCT-SPEC.md](PRODUCT-SPEC.md) — 产品需求规格书
- [RELEASING.md](RELEASING.md) — macOS / Windows 打包、签名校验与发布流程
- [examples/coffee/zh-CN/](examples/coffee/zh-CN) — 四张开源咖啡科普练习素材（[English](examples/coffee/en)）
