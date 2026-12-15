# Linetest 代码评审清单

合入任何 PR 前，作者自查与评审人复核均应逐项核对以下五个维度。

---

## 1. 架构边界与模块化

- [ ] **单向依赖无破坏**：未跨包穿透内部路径；主进程严格遵循 `infra < domains < agent < workbench < app`；跨主进程业务子域仅经 `domains/<domain>/index.ts` 导入；渲染层 `features/*` 间零互引。
- [ ] **零债务、零循环**：`scripts/architecture-baseline.json` 保持全空，未通过新增基线豁免、禁用规则注释或放宽门禁绕过检查。
- [ ] **体量与职责合理**：文件、函数、目录密度与 CSS Module 均满足机械门禁；未引入新的大杂烩 `utils.ts` 或超长巨型组件。
- [ ] **重大架构变更已落 ADR**：新增进程边界、核心协议变更或新外部依赖已在 `docs/architecture/adr/` 记录决策依据。

## 2. 安全、隐私与凭据隔离

- [ ] **路径围栏完整**：任何来自智能体、插件或外部输入的路径均先经 `fs.realpath` 规范化，拒绝目录穿越与作品外写访问。
- [ ] **零密钥泄露**：API Key、令牌、MCP 敏感启动参数与用户私有绝对路径未进入 `WorkbenchSnapshot`、作品 `linetest.json`、错误提示文本或普通日志。
- [ ] **凭据端点绑定**：云端模型/配音/识别配置更换服务商、站点或自定义地址时，正确校验端点归属并要求重填凭据；请求不跟随非预期重定向。
- [ ] **原子落盘**：修改 `linetest.json` 或 `config.json` 均采用同目录临时文件 + 原子 `rename`，`config.json` 保持 `0600` 权限。

## 3. 确定性、定稿锁与数据一致性

- [ ] **纯帧确定性**：`scene-runtime` 与模板代码无挂钟时间、无随机源、无非确定性动画；修改模板源码时已更新 `SCENE_TEMPLATE_RUNTIME_VERSION` 与对应哈希快照。
- [ ] **整数时间基**：所有时间轴读写均使用整数 `60,000` Tick 与有理数帧换算，无浮点累积误差。
- [ ] **修改卡与定稿锁**：涉及时间轴/画面/旁白/变量/精华版的改动经修改卡流转，尊重定稿锁（整卡拦截）、审阅版本核对与按卡撤销依赖。
- [ ] **双主题隔离**：工作台 UI 仅使用语义 CSS 变量（无硬编码色值）与 `shared/ui` 自研控件；界面明暗主题绝不影响成片画布像素。

## 4. 扩展契约与开源许可

- [ ] **SDK 契约兼容**：如改动 `packages/plugin-sdk/src/index.ts`，已评估 SemVer 影响，执行 `pnpm architecture:api-surface:update` 并同步更新 [PLUGIN-SDK.md](../extending/PLUGIN-SDK.md)。
- [ ] **许可合规**：未引入 GPL、AGPL、LGPL-3.0 或受限商业依赖；涉及 FFmpeg 或内置导演依赖变更时，确认打包期许可闸门通过。

## 5. 测试、注释与文档同步

- [ ] **严格 TypeScript**：无 `any`、`as unknown as T`、`!`、`@ts-ignore` 或 `eslint-disable`。
- [ ] **中文注释与文档同步**：新增公共 API、关键不变量与复杂边界已写中文注释（解释“为什么”）；接口或目录变更已同步更新 `docs/`。
- [ ] **本地全量验收通过**：已运行 `pnpm check:local` 且零警告通过；PR 说明中诚实列出已验证项与未覆盖项（如 Windows、真实密钥、真实桌面端交互）。
