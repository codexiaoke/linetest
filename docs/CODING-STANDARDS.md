# Linetest 代码规范

本规范适用于仓库内所有正式代码与测试代码。产品依据见 [PRODUCT-SPEC.md](PRODUCT-SPEC.md)，分层与协议见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 1. 职责与可读性

- 一个模块只负责一项明确的业务或技术能力，一个函数完成一件可命名的事。入口层做参数转换与校验，领域层（`core`）做纯逻辑判断与求值，适配层（`main` / `native`）负责系统与外部交互。
- 先写清晰顺直的正常路径，再用提前返回（early return）显式处理拒绝、冲突、取消与异常。禁止用多层嵌套三元表达式、隐式类型转换或超长链式调用压缩代码。
- 命名直接表达业务语义（如 `resolveTimelineAnchors`、`applyDraftCardPreview`），避免 `data`、`info`、`manager`、`handle`、`helper` 等空泛词。有单位的数值必须在类型或变量名中标明单位（如 `durationTicks`、`offsetMs`、`frameIndex`）。
- 单个手写业务源码文件约超过 300 行、单个函数约超过 60 行、控制流嵌套超过 3 层时，检查是否混入了多重职责并合理拆分；不要建大杂烩式的根级 `utils.ts` 或 `common.ts`。
- 不保留注释掉的废弃代码、不可达分支或伪造成功的空实现。

## 2. 命名、目录与导出边界

| 对象 | 命名约定 |
|---|---|
| TS 普通源码文件 | `kebab-case.ts`，如 `timeline-resolver.ts`、`acp-host.ts`；构建与框架固定入口保留原名 |
| React 组件与样式 | `PascalCase.tsx` 及配对 `PascalCase.module.css`，如 `DiffCard.tsx` / `DiffCard.module.css` |
| React Hook | `useCamelCase.ts`，如 `useWorkSnapshot.ts` |
| 函数、变量与布尔值 | `camelCase`；布尔值优先使用 `is / has / can / should` 前缀 |
| 类型、接口与 Schema | 类型与接口用 `PascalCase`；导出的 Zod Schema 用 `camelCaseSchema` 或同名具名常量 |
| 固定协议/配置常量 | 模块级固定常量用 `UPPER_SNAKE_CASE`（如 `TICKS_PER_SECOND = 60_000`） |
| Swift 原生代码 | 类型与主文件 `PascalCase.swift`，方法与属性 `camelCase` |
| SQLite 表与列 | `snake_case` |
| 测试文件 | `*.test.ts` / `*.test.tsx` |

- 默认使用具名导出（Named Export），跨包访问**只允许通过目标包 `package.json` 声明的公开 `exports`**，严禁使用相对路径（如 `../../core/src/...`）穿透包内部文件。`index.ts` 只做公开导出聚合，不写业务逻辑。
- **桌面端渲染层（`apps/desktop/src/renderer/`）四层目录约定**（由 `scripts/check-boundaries.ts` 静态门禁强制校验，含 CSS `@import` / `composes`）：
  - 根目录仅允许入口 `index.html` 与 `index.ts`，禁止平铺组件或游离文件；桌面端 `apps/desktop/src/` 根下同样禁止脱离 `main / preload / acp-bridge / renderer / offscreen` 五大进程目录的游离源码。
  - 严格遵守 `app/ -> pages/<page>/index.ts -> features/<domain>/index.ts -> shared/` 单向依赖：`shared/` 不反向依赖上层；各 `features/<domain>/` 之间互相零依赖；`pages/` 与 `app/` 引用下层模块时只允许经公开桶入口 `index.ts`，禁止穿透内部实现文件或内部样式。
  - 页面切换统一使用 `react-router` 的 `MemoryRouter`，严禁使用会改动主帧 `window.location` 的 `BrowserRouter` 或 `HashRouter`。
  - 渲染层单测就近放置在对应领域的 `__tests__/` 下；全局色值仅允许定义在 `shared/styles/theme-tokens.css`，其余 `.tsx` / `.module.css` 零硬编码色值，单文件原则控制在 250 行以内。

## 3. 中文注释规范

代码标识符统一使用英文，手写注释与文档说明统一使用中文（协议标准名、外部 API 与专有名词保留原文）：

| 必须写中文注释的位置 | 必须交代的内容 |
|---|---|
| 包公开导出的函数、接口、类型、Schema | 职责摘要、非显然的输入前置条件、返回值单位与边界、可能抛出的错误或拒绝原因 |
| 领域规则、锚点求值、修改卡合并、定稿锁拦截 | **为什么存在这条规则、保护什么不变量**、边界冲突如何处理 |
| 帧确定性准备与抽帧逻辑（`scene-runtime`） | 哪些数据已在 `prepare` 阶段固化、`evalFrame(frame)` 的纯度保证及规避的上游非确定性坑 |
| 持久化写入、SQLite 事务、权限拦截与恢复 | 原子成功标志是什么、中途失败如何回滚或清理暂存文件（如 `scenes/.staging/`） |
| 子进程、离屏窗口、原生采集与 IPC 订阅 | 谁持有生命周期、超时多久、取消或退出时如何彻底释放进程树与句柄 |

- 注释用于解释**原因、约束与不变量**，严禁逐行把代码字面意思翻译成中文（如不要写 `// 遍历片段列表`）。代码行为变更时，必须在同一次修改中同步更新注释。

## 4. 模块单向依赖红线

| 模块 | 依赖与职责红线 |
|---|---|
| `packages/contracts` | 零内部包依赖；定义跨进程、作品文件 `linetest.json`、修改卡与工具的权威 Zod Schema |
| `packages/core` | 仅允许依赖 `contracts`；**严禁引入 DOM、Electron、Node 文件系统或网络模块** |
| `packages/plugin-sdk` | 仅允许依赖 `contracts`；定义四大扩展槽位的纯接口与注册协议 |
| `packages/scene-runtime` | 仅允许依赖 `contracts` 及白名单纯算法/渲染库；**严禁依赖 Electron 主进程或 Node 系统模块** |
| `apps/desktop/renderer` | 仅允许导入 `contracts` 与 `scene-runtime`；严禁直连 SQLite、读写磁盘或绕过 `preload` 调系统能力 |
| `apps/desktop/main` | 唯一状态源与系统装配根；持有唯一 `node:sqlite` 连接、文件原子写入、ACP 宿主、插件宿主与子进程调度 |
| `native/mac-capture` | 只实现有类型的单窗口采集与窗口内点击坐标同步，不掺杂业务剪辑状态；严禁对外部输入使用 `try!` / 强制解包 |

## 5. TypeScript、React 与双主题视觉规范

- **严格类型**：保持 `strict: true`、`noUncheckedIndexedAccess: true`、`exactOptionalPropertyTypes: true`。**严禁使用裸 `any`、`as unknown as T`、非空断言 `!` 或 `@ts-ignore`**。磁盘 JSON、IPC 入参、ACP 消息与插件输出一律按 `unknown` 接收并经 `zod` 校验后转为领域类型。
- **互斥状态建模**：使用可区分联合类型（Discriminated Union，如 `{ status: 'idle' } | { status: 'running'; jobId: string }`）表达状态机，禁止用多个松散布尔值拼凑状态。
- **异步生命周期**：所有 Promise 必须被等待、返回或交由带错误收敛的任务队列托管；严禁无错误处理的悬空调用或无限轮询。
- **渲染层控件**统一通过 `shared/ui/index.ts` 使用自研组件。按钮、输入框及多行文本域使用统一外观。选择、分段、滑块、开关、多选、进度、折叠与模态交互使用对应组件，保留键盘操作、可访问名称、禁用状态与焦点恢复。模态操作失败时在弹窗内显示错误。
  - ESLint 禁止原生 `select / option / optgroup / progress / meter / details / summary / dialog` 和 `type="range|checkbox|radio|color|date"` 输入。业务层（`app / pages / features`）禁止直接写 `input / textarea`，一律由 `TextField / TextArea` 提供文本编辑语义。
- **工作台双主题（暗黑科技风 / 白天明亮风）与成片样式隔离**：
  - 工作台界面默认采用**暗黑科技风（`dark`）**，同时完整支持**白天明亮风（`light`）**及跟随系统切换，通过根容器 `data-theme="dark" | "light"` 切换语义化 CSS 变量 Token（背景层级、边框、主次文本、强调色、语义状态色、阴影）。
  - 工作台组件样式统一使用 `*.module.css` 引用语义 CSS 变量，**严禁在组件中硬编码十六进制或 RGB 颜色值**；明暗两套主题均须保证文本对比度清晰、高密度控件层次分明。
  - **严格隔离铁律**：工作台 UI 的 `data-theme` 与 CSS 变量**严禁渗透或影响预览窗及离屏窗口内的 `scene-runtime` 视频成片画布**。成片画面的配色只由作品 `linetest.json` 自身的主题配置决定，切换软件黑白界面绝不能改变视频成片任何一帧像素。

## 6. 时间刻度与纯帧确定性铁律

- 时间轴内部一律使用整数 Tick（`1 秒 = 60,000 Ticks`），非整帧率（如 `24000/1001`）必须从绝对帧号通过有理数换算 Tick 边界，严禁逐帧累加取整误差或使用浮点秒做持久化计算。
- `scene-runtime` 与自定义画面组件内**严禁调用 `Math.random()`、`Date.now()`、`performance.now()`、不受控 `setTimeout / setInterval / requestAnimationFrame`、自动播放动画入口（如 `animate()`）或 CSS `transition`**。任何给定帧号 `frame` 乱序重复求值的结果必须逐字节/逐像素一致。

## 7. 持久化、SQLite 与安全边界

- **原子文件写入**：更新 `linetest.json` 与 `~/.linetest/config.json` 时，必须先写入同目录临时文件并刷新缓冲，再执行原子 `rename` 替换目标文件，防止进程中断产生半截损坏文件。`~/.linetest/config.json` 权限固定设为 `0600`。
- **SQLite 事务纪律**：`.linetest/index.sqlite` 仅使用参数化 SQL；同一业务动作的多表更新放入单个短事务同步提交，严禁在事务内等待网络、模型响应、子进程或人工确认。
- **路径安全围栏**：ACP 宿主校验文件权限时必须先经 `fs.realpath` 解析真实祖先路径（防软链接与 `..` 目录穿越），对作品目录外路径与 `linetest.json` 主文件的直接写请求一律硬性拒绝。

## 8. 代码格式与本地验收

- Prettier 统一格式：单引号、尾逗号 `all`、行宽 100 列、2 空格缩进、UTF-8、LF 换行。
- CSS Modules 中若引用全局 `@keyframes` 必须显式声明 `:global(...)`，本文件私有动画在本文件内定义。
- 每次交付前必须通过 `pnpm check:local`（依次执行格式检查、ESLint `--max-warnings 0`、全仓 TypeScript 类型检查、`check-boundaries` 包边界检查与 Vitest 测试套件）。测试只允许使用系统临时目录与合成夹具数据，严禁触碰用户真实配置或真实作品目录。
