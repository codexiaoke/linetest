# Linetest 仓库开发约定

本文件约束本仓库的人工与 AI 协作修改。产品需求唯一依据见 [产品文档](docs/PRODUCT-SPEC.md)，系统分层与协议见 [技术架构](docs/ARCHITECTURE.md)，编码、主题与注释细则见 [代码规范](docs/CODING-STANDARDS.md)。

## 当前状态

- **第 1 阶段端到端 MVP 已落地并通过本地全量门禁与 Electron 整机验收**：`packages/contracts`、`packages/core`、`packages/plugin-sdk`、`packages/scene-runtime` 与 `apps/desktop`（主进程持久化与作品独占锁、ACP 宿主与内置 `stdio` MCP 八工具桥、暗黑/明亮双主题三栏剪辑台、右侧全高内联交互面板、离屏抽帧与逐帧确定性 MP4 导出）均已交付。
- **待第 2 阶段推进**：`native/mac-capture`（macOS `ScreenCaptureKit` 原生单窗口录制）、第三方生成模型/素材源插件实例接入、`custom_scene` 导出期编译打包与多集课程视图。

## 工作准则

- 动工前先检查当前分支与工作区差异，保留已有改动，通读所涉包的公开契约与上述三份文档。
- 每个阶段开工前必须明确范围、交付物与验收方法并取得用户确认；阶段内常规实现与修复不重复请示，涉及架构变更、新增外部依赖或超出范围时先停下说明影响。
- 代码标识符用英文；公共接口、领域不变量、状态转换、帧确定性约束与资源释放必须写中文注释，行为变更时同步更新注释、测试与文档。
- 规范约束新写与修改范围，不擅自删除已有能力；未接通能力如实展示空态或说明，严禁伪造成功返回。

## 不可破坏的边界

- **单向依赖**：`contracts` 零内部依赖；`core`、`plugin-sdk`、`scene-runtime` 仅依赖 `contracts`（`core` 零 DOM/Node FS 依赖，`scene-runtime` 零 Electron 主进程依赖）；跨包仅经声明的 `exports` 访问，禁止相对路径穿透。
- **状态唯一源**：主进程持有作品唯一可变状态与唯一 `node:sqlite` 连接；`renderer` 只消费只读快照并经固定 `preload` 接口发送结构化命令，不另建业务状态机。
- **双主题与画面隔离**：工作台 UI 通过语义 CSS 变量同时支持暗黑科技风（默认 `dark`）与白天明亮风（`light`）切换，严禁硬编码色值；工作台界面主题必须与 `scene-runtime` 视频成片画面主题严格隔离，切换软件外观绝不改变成片像素。
- **时间与帧确定性**：时间轴底层统一使用整数 `60,000 ticks/s` 与有理数帧换算；`scene-runtime` 与自定义画面严格遵循「准备固化 + `evalFrame(frame)` 纯函数抽帧」，严禁随机数、挂钟时间与不受控过渡。
- **ACP 安全与修改卡铁律**：ACP 智能体绝不直接改写 `linetest.json`、解锁定稿或访问作品目录外路径（含 `~/.linetest/config.json`）；一切时间轴与画面改动（含 `scenes/.staging/` 暂存组件）必须经宿主校验后转为修改卡，经用户接受才可生效；敏感文件落盘统一走临时文件加原子 `rename`。
- **许可证红线**：严禁引入 GPL 传染依赖或受限商业库（如 Remotion、GSAP、`elkjs`、启用 GPL 的 FFmpeg）。

## 验证与交付

- 本地验收统一执行 `pnpm check:local`（格式、ESLint、类型、包边界检查与 Vitest），纯本地运行，不配置云端 CI。
- 测试一律使用临时目录与合成数据，严禁读写用户真实 `~/.linetest/config.json` 或真实作品目录。
- 检查通过后在当前分支创建清晰的本地提交并报告提交号；合并与推送须经授权。汇报严格区分「已实现」「已验证」「未验证」，未跑或失败项如实说明。
