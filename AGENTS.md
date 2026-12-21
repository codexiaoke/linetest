# Linetest 仓库开发约定

本文件约束本仓库的人工与 AI 协作修改。开始动工前，请按需查阅权威文档：

- **产品需求唯一依据**：[产品规格书（PRODUCT-SPEC.md）](docs/PRODUCT-SPEC.md)
- **开发者文档中心**：[docs/README.md](docs/README.md)
- **系统架构、模块地图与不变量**：[OVERVIEW.md](docs/architecture/OVERVIEW.md) · [MODULE-MAP.md](docs/architecture/MODULE-MAP.md) · [INVARIANTS.md](docs/architecture/INVARIANTS.md)
- **编码与机械门禁 / 测试 / 评审规范**：[CODING-STANDARDS.md](docs/standards/CODING-STANDARDS.md) · [TESTING-STANDARDS.md](docs/standards/TESTING-STANDARDS.md) · [CODE-REVIEW-CHECKLIST.md](docs/standards/CODE-REVIEW-CHECKLIST.md)
- **外部扩展与协议参考**：[Plugin SDK](docs/extending/PLUGIN-SDK.md) · [IPC 与导演工具](docs/protocols/IPC-AND-TOOLS.md) · [ASR MCP 协议](docs/protocols/ASR-MCP-PROTOCOL.md) · [HTML 运行时](docs/protocols/UI-REPLICA.md) · [发布流程](docs/RELEASING.md)

---

## 一、工作准则

1. **先查再改**：动工前检查当前分支与工作区差异，保留已有改动，通读所涉包的公开契约与相关 ADR。
2. **范围确认**：每个阶段开工前明确范围、交付物与验收方法并取得用户确认；阶段内常规实现与修复不重复请示，涉及架构边界调整、新增外部依赖、SDK 破坏性变更或超出范围时先停下说明影响。
3. **语言与注释**：代码标识符用英文；公共接口、领域不变量、状态转换、帧确定性约束与资源释放必须写中文注释（解释**原因与不变量**，不翻译代码字面）。行为变更时同步更新注释、测试与文档。
4. **如实实现**：不擅自删除已有能力；未接通能力如实展示空态或说明，严禁伪造成功返回或绕过门禁。

---

## 二、不可破坏的架构红线

1. **单向无环与公开桶封装**：
   - 共享包：`contracts` 零内部依赖；`core` / `plugin-sdk` / `scene-runtime` 仅依赖 `contracts`（`core` 零 DOM/Node FS；`scene-runtime` 零主进程/Node 依赖）；跨包一律走 `package.json` 公开 `exports`。
   - 主进程五层单向依赖：`infra < domains < agent < workbench < app`，跨业务子域仅经 `domains/<domain>/index.ts` 导入。
   - 渲染层四层 FSD：`app -> pages/<page>/index.ts -> features/<domain>/index.ts -> shared`，各 `features/*` 之间零互引。
   - 全仓强制 **0 运行时循环依赖、0 类型循环依赖、0 基线豁免**（`scripts/architecture-baseline.json` 保持全空）。
2. **体量与复杂度门禁（零豁免）**：通用 TS `max-lines ≤ 350`、渲染层 `≤ 250`、测试 `≤ 600`、函数 `≤ 80`（渲染 TSX `≤ 150`）、圈复杂度 `≤ 15`（测试 `≤ 20`）、嵌套 `≤ 3`、参数 `≤ 4`、单目录业务源码 `≤ 15`、CSS Module `≤ 350`、禁止 `../../../../*` 深层相对导入。严禁使用 `any`、`as unknown as T`、`!`、`@ts-ignore` 或 `eslint-disable`。
3. **状态唯一源与原子落盘**：Electron 主进程持有 `linetest.json` 与 `.linetest/index.sqlite` 的唯一写权；渲染进程只消费不可变快照并经 Preload 窄桥派发请求。`linetest.json` 与 `~/.linetest/config.json`（权限 `0600`）一律通过同目录临时文件 + 原子 `rename` 写盘；SQLite 只用短事务与参数化 SQL。
4. **双主题与成片绝对隔离**：工作台 UI 通过语义 CSS Token 支持 `dark` / `light` 切换，严禁硬编码色值，业务控件一律使用 `shared/ui`；工作台外观主题绝不渗透进 `scene-runtime` 视频成片画布。
5. **整数时间基与纯帧确定性**：时间轴底层统一 `60,000 ticks/s` 与有理数帧换算；`scene-runtime` 与自定义画面严格遵循「`prepare` 固化 + `evalFrame(frame)` 纯函数」，禁止 `Math.random`、`Date.now`、`new Date`、`performance.now`、`crypto.randomUUID` 与不受控 CSS 动画。
6. **对话主导、修改卡与安全沙箱**：所有剪辑修改经修改卡或整片方案卡审阅，任何档位都不可绕过定稿锁（`blocked_by_lock`）。外接 ACP 命令由智能体沙箱负责，命令和工具只授权一次。结构化文件操作与文件代理按 `fs.realpath` 保护作品内的 `linetest.json`、`.linetest/` 和 `.pi/` 免遭改写，禁止读写 `~/.linetest/config.json`，凭据绝不进入快照、作品目录或日志。宿主工具仍须校验授权。
7. **Plugin SDK 表面锁定**：改动 `packages/plugin-sdk/src/index.ts` 时须评估 SemVer 影响、执行 `pnpm architecture:api-surface:update` 并同步更新文档。
8. **许可证红线**：严禁引入 GPL 传染依赖或受限商业库（Remotion、GSAP、`elkjs`、`waveform-data`、启用 GPL/nonfree 的 FFmpeg）；随包 FFmpeg 与内置导演须通过构建期许可闸门。

---

## 三、验证与交付纪律

- **本地全量门禁**：交付前必须通过 `pnpm check:local`（Prettier、`eslint --max-warnings 0`、`tsc -b`、`check:boundaries` 含 SDK API 表面核验、全量 Vitest 与桌面端/导演/适配器构建）。GitHub Actions 仅跑双平台发布打包与 PR 标题校验。
- **测试隔离**：Vitest 默认重定向 `LINETEST_CONFIG_DIR` 至临时目录；任何测试严禁读写用户真实 `~/.linetest/config.json` 或真实作品目录，且须使用合成夹具并自行清理临时文件。
- **真实 AI 导演端到端验收铁律**：涉及成片质感、导演技能、修改卡流转、配音/配乐或剪辑体验的验收，**严禁用脚本直拼工程冒充验收**；须在隔离配置的真实桌面端经真实 ACP 通道用自然语言驱动导演完整导出 MP4 并视听检查。脚本直建仅限底层引擎定向验证。
- **提交与汇报**：所有本地提交与 PR 标题遵循 Conventional Commits（`<type>(<scope>): <subject>`），且提交信息（标题和正文）与 PR 标题必须全部用英文，且不得署 AI 工具的名（不加 `Co-Authored-By: Claude/Codex` 等署名行或「Generated with」落款），由 `.githooks/commit-msg` 与 PR 标题检查自动拦截。检查通过后在当前分支创建本地提交并报告提交号，**未经授权不合并、不推送**。汇报严格区分「已实现」「已验证」「未验证」，未运行或失败项如实说明。
