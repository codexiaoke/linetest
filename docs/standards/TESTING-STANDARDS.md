# Linetest 测试规范

本文档约定仓库内单元测试、集成测试、端到端验证与验收汇报口径，确保测试快速、可复现、不污染本机环境。

---

## 1. 测试目录归属

测试代码必须就近归属被测模块，保持目录整洁与发现一致（见 `vitest.config.ts`）：

| 测试类型 | 存放位置 | 说明 |
|---|---|---|
| 共享包单元测试 | `packages/<pkg>/tests/**/*.test.ts` | 纯逻辑与契约校验，毫秒级完成 |
| 主进程分层/子域单元测试 | `apps/desktop/src/main/<layer>/.../__tests__/*.test.ts` | 与所属子域同目录，不平铺在 `main/` 根下 |
| 桌面端 Electron 集成/端到端测试 | `apps/desktop/src/main/__tests__/electron/` | 包含真实 Electron 进程驱动器与回归脚本 |
| 主进程共享测试夹具 | `apps/desktop/src/main/__tests__/fixtures/` | 合成 WAV / PNG / MP4 与假 ACP / ASR / TTS 桩 |
| 渲染层组件与模型测试 | `apps/desktop/src/renderer/<layer>/<domain>/__tests__/*.test.{ts,tsx}` | 测试状态派生、交互事件与只读快照渲染 |
| 架构门禁与工具脚本测试 | `scripts/**/*.test.ts` | 守护 `check-boundaries.ts`、`check-api-surface.ts` 等门禁本身 |
| 开发者扩展插件示例测试 | `docs/extending/examples/**/*.test.ts` | 确保对外文档示例随 `pnpm check:local` 持续可编译、可运行 |

---

## 2. 环境隔离与确定性纪律

- **配置目录强隔离**：`vitest.config.ts` 默认将 `LINETEST_CONFIG_DIR` 指向系统临时目录（`linetest-vitest-config-<pid>`）。任何测试严禁读写用户真实 `~/.linetest/config.json` 或真实作品目录。
- **临时文件自清理**：在测试中创建的临时作品目录、SQLite 数据库与模拟媒体文件，必须在 `afterEach` / `afterAll` 中彻底清理（`rm(..., { recursive: true, force: true })`）。
- **禁止网络与挂钟脆弱依赖**：常规 Vitest 单测不得访问公网；用注入依赖（如 `SpeechGatewayDependencies`、`fetch` 桩、内存 `PluginRegistry`）替代真实第三方接口；避免依赖墙钟 `sleep` 判定时序。
- **单测文件体量**：测试文件受 ESLint 门禁约束（`max-lines ≤ 600`、`complexity ≤ 20`、`max-depth ≤ 4`、`max-params ≤ 5`）；覆盖面大的套件应按场景拆分多个专注的测试文件。

---

### Windows 回归

- Git 按 `.gitattributes` 检出 LF，模板源码哈希与快照按相同字节校验。不要在测试中忽略换行差异。
- `fixtureLink` 优先使用原生符号链接。Windows 未获得创建权限时，拒绝链接的测试用真实目录联接点覆盖重解析点检查。需要读取目标文件的用例在父目录建立联接点。硬链接、越界拒绝与文件身份断言仍需单独验证。
- 合成的命令行工具通过 `nodeExecutable` 明确登记。Windows 由测试进程为这些脚本补上 Node 解释器。标准输入输出、许可横幅、退出码和进程回收均使用真实子进程。生产查找逻辑不执行脚本替换。
- 先构建桌面端，指向该构建使用的 Electron 可执行文件并运行真实窗口测试。离屏窗口要验证 PNG 尺寸、BGRA 长度、单像素边框和交替变色，工作台窗口按系统 DIP 取整后的内容区域核对布局。

```powershell
pnpm --filter @linetest/desktop build
$env:LINETEST_TEST_DESKTOP_ELECTRON = (Resolve-Path apps/desktop/node_modules/electron/dist/electron.exe).Path
pnpm exec vitest run apps/desktop/src/main/__tests__/electron --maxWorkers=3
```

- 性能复测使用相同分辨率、帧率、缩放和可见窗口。分开记录播放头、前台画面提交、长任务、进程私有内存与整机 CPU 占比。纯视频观察实际画布绘制，合成画面观察前台文档切换。静态画面只在内容发生变化时更新，提交次数不可换算为显示器帧率。

#### 启动、页面切换与内存

- 主进程构建合并高频加载的共享包，测试时用生产构建交替启动基线和候选版本，分别预热。记录从启动到建窗、文档加载、首页可见并完成两次动画帧回调的时间。另验构建后的独立场景线程，避免只覆盖源码入口。
- 用相同的合成工程往返设置，分别记录点击到设置内容出现、下一次绘制、返回工作台与预览恢复的时间。返回时只复用作品和时间轴引用均未改变的准备任务，失败或修改后要重新准备。分析缓存复查在空闲时启动，退出页面撤销尚未开始的任务。
- ACP 工具桥关闭后必须释放独占目录。Windows 下子进程退出与释放工作目录句柄可能存在时差，关闭流程与进程测试的目录清理允许有限次异步重试，持续失败仍需报错。
- 长时测试用含视频和静态片段的工程循环定位、播放、暂停、打开设置和返回。记录每个进程私有内存、主进程和渲染进程 JS 堆、文档数、DOM 节点与监听器数。预热后先观察自然回收，再在相同页面和播放状态比较强制回收后的基线，最后停止操作并观察回落。保留各阶段样本，不能仅凭一次峰值或一次回落判定泄漏。若回收后堆仍上升，固定播放位置并重复设置往返，比较堆快照中保留对象的类型与引用链。时间轴重新显示时，无音频的片段不得反复提交空波形更新，已完成的同一素材波形也无需重新请求。设置入口、分区切换和原生菜单应替换当前内存路由，连续往返后不能积累历史记录。

## 3. 常用验证命令

```bash
# 1. 运行单个包或子域测试（日常开发优先）
pnpm exec vitest run packages/core/tests
pnpm exec vitest run apps/desktop/src/main/domains/work/cards/__tests__
pnpm exec vitest run docs/extending/examples

# 2. 单独运行架构边界与 SDK API 表面门禁
pnpm check:boundaries

# 3. 单独运行类型检查与零警告 Lint
pnpm typecheck
pnpm lint

# 4. 提交前全量本地验收（格式 + Lint + 类型 + 边界 + 全量 Vitest + 完整构建）
pnpm check:local
```

### 可选真机环境测试变量

| 环境变量 | 用途 |
|---|---|
| `LINETEST_CONFIG_DIR` | 手动启动 `pnpm dev` 测试时隔离个人配置目录 |
| `LINETEST_TEST_AUDIO_FFMPEG` | 指向合规纯 LGPL `ffmpeg` 路径，启用真实 FFmpeg 音频混音导出测试 |
| `LINETEST_EXPORT_TIMING=1` | 导出时打印准备、帧求值、表面渲染、抓帧与写管各阶段计时 |

---

## 4. 真实 AI 导演端到端验收口径

涉及**成片观感、导演技能、修改卡流转、配音/配乐混音或剪辑体验**的改动：

1. **严禁用脚本直接拼装 `linetest.json` 冒充端到端体验验收**——脚本直建仅用于底层渲染或混音的定向回归验证。
2. 体验验收必须启动隔离 `LINETEST_CONFIG_DIR` 的真实桌面端，接入真实 ACP 智能体，仅用自然语言提示词驱动导演自主读技能、提卡、试看/抽帧复查并导出真实 MP4，再人工看画面、听音频检查结果。
3. **诚实汇报铁律**：在 PR 描述与汇报中，严格区分「已实现」「已验证（注明具体命令与真实/模拟范围）」与「未验证（如未在 Windows 真机运行、未用真实云端密钥联调等）」。
