# ADR-0004：主进程五层单向依赖与子域公开桶

- **状态**：已采纳
- **日期**：2026-12-15
- **涉及模块**：`apps/desktop/src/main`、`scripts/check-boundaries.ts`

## 背景与问题

随着语音网关、素材理解、构图推理、包装模板、整片方案卡与内置导演逐步落地，主进程原有平铺结构曾积累超过 150 个顶层文件、多个 1,100–2,400 行巨型单体以及跨文件循环依赖，导致模块边界模糊、改动影响面难以评估、外部贡献者无法快速定位入口。

## 决策

- 将 `apps/desktop/src/main/` 重构为严格 5 层单向依赖（`infra < domains < agent < workbench < app`），除极薄根入口 `index.ts` 外，禁止任何源码平铺在层目录外。
- `domains/` 按高内聚业务能力拆分为 8 个独立子域：`work`、`media`、`export`、`speech`、`templates`、`plugins`、`capture`、`update`。
- **子域公开桶约束**：跨子域引用 `domains/<domain>` 的全部导入必须经 `domains/<domain>/index.ts`，禁止穿透子域内部文件；通过 `infra/` 中的端口抽象解耦跨域回调，实现全仓零运行时循环依赖与零类型循环依赖。
- 配套实施全仓文件体量、函数复杂度、目录文件密度（≤ 15）与 CSS Module 行数（≤ 350）机械门禁，并将历史豁免基线清零。

## 考虑过的备选方案

1. **按技术类型平铺目录（`services/`、`controllers/`、`utils/`）**：随功能增长仍会膨胀为大杂烩目录，无法隔离领域内部实现细节。
2. **仅靠文档约定、不加静态门禁**：在快速迭代与多 AI 协作下，边界会在几周内迅速腐化。

## 影响与守卫

- **正向收益**：单文件规模与圈复杂度受控，主进程变更半径收敛在单子域内，测试就近归属并可独立快速执行。
- **成本与权衡**：新增跨域调用需显式维护目标子域 `index.ts` 导出清单。
- **自动化守卫**：`scripts/architecture/checks.ts` 中的 `mainPlacementViolation`、`mainImportViolation`、`checkCycleViolations` 与 `checkDirectoryDensity` 每次经 `pnpm check:local` 强制执行。
