# ADR-0003：Electron 主进程唯一状态源

- **状态**：已采纳
- **日期**：2026-12-03
- **涉及模块**：`apps/desktop/src/main`、`apps/desktop/src/preload`、`apps/desktop/src/renderer`

## 背景与问题

桌面端存在主界面操作、AI 导演并发 MCP 工具调用、后台代理/转写/构图任务与录屏写入等多路并发写入源。若渲染进程直接持有并修改作品状态或直连文件系统与 SQLite，必然造成状态竞争、审计缺失与进程间同步脆弱。

## 决策

- **Electron 主进程是作品状态、`linetest.json` 与 `.linetest/index.sqlite` 的唯一写权持有者**。
- 渲染进程只通过受 Zod 校验的 `preload` 窄桥订阅不可变 `WorkbenchSnapshot` 并派发结构化 `DesktopRequest`；自身仅维护纯视图态（播放头、当前选中项、面板展开态等）。
- 作品与全局配置的持久化写入全部经主进程「同目录临时文件 + 原子 `rename`」完成。

## 考虑过的备选方案

1. **渲染进程本地 Zustand/Redux 主状态 + 定时落盘**：无法与主进程 ACP 导演工具和后台队列安全串行化，容易互相覆盖。
2. **启用 `nodeIntegration` 让渲染进程直接访问磁盘**：破坏安全隔离，扩大 XSS 或第三方内容注入的攻击面。

## 影响与守卫

- **正向收益**：并发写入天然串行化，所有状态变更都可经过定稿锁、审阅版本校验与快照撤销栈。
- **成本与权衡**：每次新增界面交互须在 `@linetest/contracts` 中定义显式 IPC 契约并在 `main/workbench/handlers/` 注册处理器。
- **自动化守卫**：`scripts/check-boundaries.ts` 禁止 `renderer` / `offscreen` 导入任何宿主目录及 Node/Electron 系统模块；`preload/index.ts` 对每条 IPC 入参出参执行 Zod 校验。
