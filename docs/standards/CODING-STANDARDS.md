# Linetest 代码规范与机械门禁

本规范适用于仓库内所有正式源码、测试代码与扩展脚本。产品需求依据见 [PRODUCT-SPEC.md](../PRODUCT-SPEC.md)，系统分层与不变量见 [系统架构总览](../architecture/OVERVIEW.md) 和 [核心不变量](../architecture/INVARIANTS.md)。

---

## 1. 职责边界与可读性

- **单一职责**：一个模块只承担一项明确的业务或技术能力，一个函数完成一件可命名的事。入口层做参数校验与转换，领域层（`core`）做纯逻辑求值，适配层（`main` / `native`）处理系统与外部 I/O。
- **主路径清晰**：先写顺直的正常路径，用提前返回（early return）显式处理拒绝、冲突、取消与异常。禁止深层嵌套三元表达式、隐式类型转换或超长链式调用。
- **显式语义与单位命名**：函数与变量名直接表达业务语义（如 `resolveTimelineAnchors`、`applyDraftCardPreview`），避免 `data`、`info`、`manager`、`helper`、`handle` 等空泛词。有物理/时间单位的数值必须带单位后缀（如 `durationTicks`、`offsetMs`、`frameIndex`、`sampleRate`）。
- **拒绝大杂烩与死代码**：禁止建立根级 `utils.ts` / `common.ts`；不保留注释掉的废弃代码、不可达分支或伪造成功的空实现。

---

## 2. 机械门禁阈值表（零豁免政策）

所有关键体量、复杂度与分层约束均由 ESLint 与 `scripts/check-boundaries.ts` 在 `pnpm check:local` 强制执行。**`scripts/architecture-baseline.json` 已全量清零，禁止向基线新增任何豁免条目。**

| 维度 | 适用范围 | 硬性上限 / 规则 | 执守工具 |
|---|---|---|---|
| **单文件有效行数**（忽略空行与注释） | 通用业务 TS/TSX/MJS | `≤ 350` 行 | `eslint` (`max-lines`) |
| **单文件有效行数**（忽略空行与注释） | `apps/desktop/src/renderer/**/*.{ts,tsx}` | `≤ 250` 行 | `eslint` (`max-lines`) |
| **单文件有效行数**（忽略空行与注释） | 全部测试文件 (`*.test.*`, `__tests__/`, `tests/`) | `≤ 600` 行 | `eslint` (`max-lines`) |
| **单函数有效行数**（忽略空行与注释） | 通用业务 TS/MJS | `≤ 80` 行 | `eslint` (`max-lines-per-function`) |
| **单函数有效行数**（忽略空行与注释） | 渲染层 TSX 组件 (`renderer/**/*.tsx`) | `≤ 150` 行 | `eslint` (`max-lines-per-function`) |
| **圈复杂度** | 业务代码 / 测试代码 | `≤ 15` / `≤ 20` | `eslint` (`complexity`) |
| **最大控制流嵌套深度** | 业务代码 / 测试代码 | `≤ 3` / `≤ 4` | `eslint` (`max-depth`) |
| **函数最大参数个数** | 业务代码 / 测试代码 | `≤ 4` / `≤ 5`（多参数用选项对象） | `eslint` (`max-params`) |
| **深层相对路径导入** | 业务代码 | 禁止 `../../../../*`（≥ 4 层上跳） | `eslint` (`no-restricted-imports`) |
| **单目录直属非测试源码数** | `packages/**`, `apps/desktop/src/**`, `scripts/**` | `≤ 15` 个 | `check-boundaries.ts` |
| **CSS Module 有效行数** | 全部 `*.module.css` | `≤ 350` 行 | `check-boundaries.ts` |
| **循环依赖** | 全仓非测试源码（含 `import type`） | **0 运行时循环、0 类型循环** | `check-boundaries.ts` (Tarjan SCC) |
| **主进程五层依赖与子域封装** | `apps/desktop/src/main/**` | `infra < domains < agent < workbench < app`；跨子域仅经 `index.ts` | `check-boundaries.ts` |
| **渲染层四层 FSD** | `apps/desktop/src/renderer/**` | `app -> pages/<p>/index.ts -> features/<f>/index.ts -> shared`；`features` 间 0 互引 | `check-boundaries.ts` |
| **SDK 公开 API 表面** | `packages/plugin-sdk/src/index.ts` | 与 `packages/plugin-sdk/api-surface.json` 严格一致 | `check-api-surface.ts` |

---

## 3. 命名、目录与导出约定

| 对象 | 命名约定 |
|---|---|
| TS 普通源码文件 | `kebab-case.ts`（如 `timeline-resolver.ts`、`acp-host.ts`）；框架固定入口保留原名 |
| React 组件与样式 | `PascalCase.tsx` 及配对 `PascalCase.module.css`（如 `DiffCard.tsx` / `DiffCard.module.css`） |
| React Hook | `useCamelCase.ts`（如 `useWorkSnapshot.ts`） |
| 函数、变量与布尔值 | `camelCase`；布尔值优先使用 `is / has / can / should` 前缀 |
| 类型、接口与 Schema | 类型与接口用 `PascalCase`；Zod Schema 用 `PascalCaseSchema` 或语义常量名 |
| 模块级固定常量 | `UPPER_SNAKE_CASE`（如 `TICKS_PER_SECOND = 60_000`） |
| 场景模板外置源码 | `*.tpl.js`（经 Vite `?raw` 导入，`.prettierignore` 与 ESLint 排除以保持 SHA-256 快照一致） |
| Swift 原生代码 | 类型与主文件 `PascalCase.swift`，方法与属性 `camelCase` |
| SQLite 表与列 | `snake_case` |
| 测试文件 | `*.test.ts` / `*.test.tsx` |

- **具名导出与桶文件职责**：默认使用具名导出（Named Export）。跨包访问必须经 `package.json` 声明的公开 `exports`；`index.ts` 只做公开导出聚合，不写业务逻辑。
- **桌面端目录归属**：`apps/desktop/src/` 根下只允许 `main / preload / acp-bridge / renderer / offscreen` 五个进程目录；`renderer/` 根下只允许 `index.html` 与 `index.ts`。

---

## 4. 中文注释规范

代码标识符统一使用英文，手写注释与工程文档统一使用中文（协议标准名、外部 API 与专有名词保留原文）：

| 必须写中文注释的位置 | 必须交代的内容 |
|---|---|
| 包公开导出的函数、接口、类型、Schema | 职责摘要、非显然前置条件、返回值单位与边界、可能抛出的错误或拒绝原因 |
| 领域规则、锚点求值、修改卡合并与定稿锁 | **为什么存在这条规则、保护什么不变量**、冲突如何处理 |
| 帧确定性准备与抽帧逻辑（`scene-runtime`） | 哪些数据在 `prepare` 阶段固化、`evalFrame(frame)` 纯度保证及规避的上游坑点 |
| 持久化写入、SQLite 事务与路径权限拦截 | 原子成功标志、中途失败回滚策略与暂存文件清理路径 |
| 子进程、离屏窗口、原生采集与 IPC 订阅 | 生命周期归属、超时策略、取消或退出时的进程树与句柄释放 |

- 注释解释**原因、约束与不变量**，严禁逐行直译代码字面意思（如不要写 `// 遍历片段数组`）。代码行为变更时必须同步更新注释。

---

## 5. TypeScript、React 与双主题视觉规范

- **严格类型**：全仓启用 `strict: true`、`noUncheckedIndexedAccess: true`、`exactOptionalPropertyTypes: true`。**严禁使用 `any`、`as unknown as T`、非空断言 `!` 或 `@ts-ignore` / `eslint-disable`**。磁盘 JSON、IPC 入参、ACP 消息与插件输出一律以 `unknown` 接入并经 Zod 校验。
- **互斥状态建模**：使用可区分联合（Discriminated Union，如 `{ status: 'idle' } | { status: 'running'; jobId: string }`）表达状态机，禁止用多个松散布尔值拼凑互斥态。
- **异步生命周期**：所有 Promise 必须被等待、返回或交由带错误收敛的队列托管；禁止悬空异步调用与无限轮询。
- **自研 UI 控件纪律**：
  - 渲染层统一使用 `shared/ui/index.ts` 导出的自研控件，保留键盘可达性、无障碍名称、禁用态与焦点恢复。
  - ESLint 禁止在 TSX 中直接使用原生 `select / option / optgroup / progress / meter / details / summary / dialog` 与 `input[type="range|checkbox|radio|color|date"]`；业务层（`app / pages / features`）禁止直接写原生 `input / textarea`，一律使用 `TextField` / `TextArea`。
- **工作台双主题与成片绝对隔离**：
  - 工作台 UI 通过 `data-theme="dark" | "light"` 消费 `shared/styles/theme-tokens.css` 语义 CSS 变量，默认 `dark`（暗黑科技风），完整支持 `light`（白天明亮风）与跟随系统；严禁在组件或样式文件中硬编码色值。
  - CSS Modules 引用全局 `@keyframes` 须显式声明 `:global(...)`。
  - 工作台主题与 `scene-runtime` 视频成片画布严格隔离，切换软件黑白外观绝不改变成片像素。

---

## 6. 时间刻度、纯帧确定性与安全落盘

- **整数 Tick**：底层固定 `60,000 ticks/s` 与有理数帧率换算，严禁浮点秒累计误差。
- **纯帧确定性**：`packages/scene-runtime/src/**` 与自定义画面内禁止 `Math.random()`、`Date.now()`、`new Date()`、`performance.now()`、`crypto.getRandomValues()`、`crypto.randomUUID()`、不受控定时器与 CSS `transition`。
- **原子落盘与 SQLite**：更新 `linetest.json` 与 `~/.linetest/config.json` 必须先写同目录临时文件再原子 `rename`（`config.json` 权限固定 `0600`）；SQLite 仅用参数化 SQL，多表写入放入单个短事务，绝不在事务内等待网络、模型或人工确认。
- **路径围栏与零凭据泄露**：路径校验必须先 `fs.realpath` 规范化；服务密钥、令牌与敏感启动参数严禁进入渲染快照、作品目录或普通日志。

---

## 7. 代码格式、提交信息与本地验收

- **Prettier 统一格式**：单引号、尾逗号 `all`、行宽 `100`、2 空格缩进、UTF-8、LF。
- **Conventional Commits**：本地提交与 PR 标题均须遵循 `<type>(<scope>): <subject>`，提交信息（标题和正文）与 PR 标题必须全部用英文，不得出现中文、日文、韩文字符或全角标点，也不得署 AI 工具的名（`Co-Authored-By: Claude/Codex/Gemini` 等署名行、「Generated with」落款）（经 `.githooks/commit-msg` 与 GitHub Actions 自动校验）。
- **交付门禁**：每次提交前必须通过 `pnpm check:local`（依次运行 Prettier、`eslint --max-warnings 0`、`tsc -b`、`check-boundaries`、全量 Vitest 与桌面端/导演/适配器构建）。
