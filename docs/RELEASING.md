# Linetest 发布与双平台打包指南

本文档说明 Linetest 桌面端（macOS arm64 与 Windows x64）的 GitHub Actions 自动打包、纯 LGPL FFmpeg 编译校验、主仓库 GitHub Releases 自动发布流程，以及未签名与平台差异说明。

> 架构背景：`codexiaoke/linetest` 已作为开源仓库公开，桌面端安装包、更新元数据与客户端内置更新检查器均统一指向主仓库 `codexiaoke/linetest` 的 GitHub Releases。

---

## 1. 双平台打包与发布流水线（GitHub Actions）

工作流文件位于 [`.github/workflows/release.yml`](../.github/workflows/release.yml)，包含四个作业：

1. **`package-mac`（`macos-15` Apple Silicon）**：
   - 核对标签版本号与 `apps/desktop/package.json` 一致；
   - 按构建脚本哈希缓存或使用 `scripts/build-ffmpeg-lgpl.sh` 编译纯 LGPL-2.1 静态版 `ffmpeg` / `ffprobe`（含静态 `dav1d`）并执行 `verify-ffmpeg-bundle.mjs`；
   - 编译 `native/mac-capture`（`swift build -c release`）单窗口采集工具；
   - 运行 `scripts/build-speech-runtime-mac.sh` 编译并校验离线语音组件，打包后从应用内执行工作器 `--version`，确认可加载随包动态库。语音模型由用户另行下载或导入。
   - 运行 `pnpm --filter @linetest/desktop pack:mac:dmg`，上传 `Linetest-<version>-arm64.dmg` 与 `.dmg.blockmap` 为 Actions Artifact `linetest-mac-arm64`。
2. **`ffmpeg-win`（`ubuntu-latest`）**：
   - 使用 `scripts/build-ffmpeg-lgpl-win.sh` 与公共校验片段 `scripts/ffmpeg-source-common.sh`，下载固定版本 **FFmpeg 9.1** 上游源码并执行 SHA-256 与官方 PGP 签名校验；
   - 通过 `mingw-w64` 交叉编译纯 LGPL-2.1 静态版 `ffmpeg.exe` / `ffprobe.exe`（严禁 `--enable-gpl` / `--enable-nonfree` / `--enable-version3` 及第三方编解码库），启用 Windows 原生线程（`w32threads`）、Media Foundation（`h264_mf`）及静态 `zlib`（供 PNG 回退管道使用）；
   - 以脚本内容哈希缓存至 `actions/cache`，构建后自检 `config.h` / `ffbuild/config.mak` 开关与 `objdump -p` 导入表（仅允许 Windows 系统内置 DLL，严禁 `libwinpthread` / `libgcc_s` / `libstdc++` / `zlib1.dll`）。
3. **`package-win`（`windows-latest`）**：
   - 下载 `ffmpeg-win32-x64` 产物至 `apps/desktop/vendor/ffmpeg/win32-x64/`；
   - 在真实 Windows 环境执行 `ffmpeg.exe -version`、`ffprobe.exe -version`、`node scripts/verify-ffmpeg-bundle.mjs`（纯 JS PE 导入表 + 横幅闸门）；
   - 在 MSVC x64 开发环境中用 Git Bash 运行 `scripts/build-speech-runtime-win.sh`，校验离线语音组件，打包后从 `win-unpacked` 执行工作器 `--version`。
   - 执行 1 秒 `lavfi → rawvideo BGRA → stdin` 管道编码冒烟测试（优先测试 `h264_mf`，若无 GPU/MFT 的无头 runner 无法创建 MF 会话则打印告警并验证 `mpeg4` 回退编码）；
   - 运行 `pnpm --filter @linetest/desktop pack:win`，构建并打包 NSIS 安装包与便携 ZIP，上传为 Actions Artifact `linetest-win-x64`。
4. **`publish-release`（仅 `v*` 标签触发，`ubuntu-latest`）**：
   - 使用仓库内置 `GITHUB_TOKEN`（仅本作业申请 `contents: write`，无需配置额外 PAT）；
   - 下载 macOS 与 Windows 产物、核对版本号齐全、生成 `SHA256SUMS.txt`；
   - 自动在 `codexiaoke/linetest` 创建或更新对应 GitHub Release，并结合 `.github/release.yml` 自动分组生成更新说明（带 `-` 预发布后缀的标签自动标记为 Pre-release）。

---

## 2. 触发方式

### 2.1 手动触发（选分支做预构建，不自动发 Release）

1. 打开 `codexiaoke/linetest` → **Actions** → **Release Desktop App**；
2. 点击 **Run workflow**，选择目标分支后触发；
3. 完成后在本次运行页面的 **Artifacts** 下载 `linetest-mac-arm64`、`linetest-win-x64`（保留 30 天）与 `ffmpeg-win32-x64`（保留 7 天）。

### 2.2 标签触发（正式/测试版本发布）

1. 先确认 `apps/desktop/package.json` 的 `version` 与待打标签一致（例如 `0.1.3` 对应标签 `v0.1.3`）；
2. 推送形如 `v*` 的标签（如 `git tag v0.1.3 && git push origin v0.1.3`）；
3. 默认由 `Release Desktop App` 工作流自动打包双平台并发布。

### 2.3 本机打包 macOS，Actions 打包 Windows

1. 推送标签前将仓库 Actions 变量 `LINETEST_LOCAL_MAC_TAG` 设为完整标签名（含 `v`）。仅匹配该标签的运行跳过 `package-mac` 和依赖它的 `publish-release`，Windows 构建和校验照常执行。
2. 在同一提交的干净 Apple Silicon 工作区按第 1 节校验 FFmpeg、录屏工具和语音运行库，执行 `CSC_IDENTITY_AUTO_DISCOVERY=false pnpm --filter @linetest/desktop pack:mac:dmg`。检查 DMG 与包内组件，下载对应提交的 `linetest-win-x64`。
3. 按 `publish-release` 的文件清单生成并核对 `SHA256SUMS.txt`，将本机 DMG、blockmap、Windows 产物与校验文件一并上传至主仓库的对应 Release。核对附件后发布并清除本次临时变量。清除后若重新触发该标签的完整工作流，云端产物会覆盖同名附件。

---

## 3. 发布到 `codexiaoke/linetest-releases` 的两种方式

### 方式 A：本地运行发布脚本（推荐，无需在 CI 存令牌）

本方式直接复用维护者本机已登录的 `gh` CLI 会话（脚本不读取也不打印任何令牌），适合个人或小团队零持久化 Secret 维护。

前置条件：本机已安装 Node.js 24 与 GitHub CLI（`gh auth status` 已登录且对两个仓库均有权限）。

1. **默认预演（`--dry-run`）**：不执行任何远端操作，仅打印计划执行的 `gh` 命令：
   ```bash
   node scripts/publish-windows-release.mjs v0.1.3
   ```
   如需指定某次工作流运行编号：
   ```bash
   node scripts/publish-windows-release.mjs v0.1.3 --run-id <run-id>
   ```
2. **确认后正式执行（`--yes`）**：
   ```bash
   node scripts/publish-windows-release.mjs v0.1.3 --yes
   ```
   脚本会依次完成：
   - 从 `codexiaoke/linetest` 查询该标签最近一次成功的 `windows-package.yml` 运行并下载 `linetest-win-x64` 到临时目录；
   - 严格校验目录内同时存在 `Linetest-<version>-win-x64.exe` 与 `Linetest-<version>-win-x64.zip` 且版本号与标签一致（存在多余或版本不匹配文件时立即中止）；
   - 检查 `codexiaoke/linetest-releases` 是否已存在同名 Release：
     - **已存在**（例如 macOS 已先建好 Release）：执行 `gh release upload --clobber` 追加覆盖 Windows 资产，不改变原有草稿/正式状态与发布说明；
     - **不存在**：执行 `gh release create <tag> --draft --title "Linetest <tag>"` 创建草稿 Release 并上传资产；
   - 退出前自动清理临时目录。
3. 在浏览器打开 `codexiaoke/linetest-releases/releases`，核对草稿资产并完善更新说明后手动点击 **Publish release**。

### 方式 B：配置 `LINETEST_RELEASES_TOKEN` 实现标签触发全自动发布（可选）

如果希望推送 `v*` 标签后由 CI 自动创建/追加草稿 Release，可为私有源码仓库配置最小权限的 Fine-grained PAT：

> **安全红线**：**切勿**将权限过大的 **Classic PAT**（例如拥有全账号 `repo` 读写权限的经典令牌）存入 Actions Secret！必须使用仅锁定单仓库的 Fine-grained PAT。

1. 打开 GitHub → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**：
   - **Token name**：例如 `linetest-ci-publish-releases`；
   - **Expiration**：按团队轮换周期设置（建议 90 天或更短）；
   - **Resource owner**：`codexiaoke`；
   - **Repository access**：选择 **Only select repositories**，**仅勾选 `codexiaoke/linetest-releases`**（不要勾选私有源码仓 `codexiaoke/linetest`）；
   - **Repository permissions**：仅将 **Contents** 设为 **Read and write**，其余全部保持 **No access**；
   - 点击 **Generate token** 并复制生成的值。
2. 打开私有仓库 `codexiaoke/linetest` → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**：
   - **Name**：`LINETEST_RELEASES_TOKEN`
   - **Secret**：粘贴上一步生成的 Fine-grained PAT。
3. 下次推送 `v*` 标签时，`publish-release` 作业会自动执行上传（规则与方式 A 一致：已有同名 Release 则追加覆盖，否则创建草稿 Release）。

---

## 4. 产物命名与安装包行为

| 产物文件名 | 类型 | 说明 |
|---|---|---|
| `Linetest-<version>-win-x64.exe` | NSIS 安装程序 | 非一键安装（`oneClick: false`），允许自选安装目录，仅当前用户安装（`perMachine: false`，无需管理员权限），创建桌面与开始菜单快捷方式 |
| `Linetest-<version>-win-x64.zip` | 便携压缩包 | 解压即用，包含随包纯 LGPL FFmpeg（`resources/ffmpeg/`）与内置 ACP 适配器 |

---

## 5. 未签名与软件更新说明

- **未签名提示**：当前阶段 Windows 安装包未配置 Authenticode 代码签名证书。用户在 Windows 10/11 首次运行安装程序时，Microsoft Defender SmartScreen 可能会弹出「Windows 已保护你的电脑」拦截提示，需点击 **更多信息** → **仍要运行** 继续安装。
- **软件更新检查**：客户端内置更新检查器默认从 `codexiaoke/linetest` 的 GitHub Releases 中按平台自动选取 `Linetest-*-arm64.dmg` / `Linetest-*-win-x64.exe`（自定义 HTTPS 更新源读取 `latest.yml` / `beta.yml`）。由于当前未签名，Windows 与 macOS 一致保持 `canAutoInstall: false`，发现新版本时引导用户打开下载链接手动安装。

---

## 6. Windows 上不可用或降级能力清单

| 能力 | Windows 现状 | 原因与替代方式 |
|---|---|---|
| 单窗口纯净录屏（拍演示） | **不可用（界面禁用并提示「仅 macOS 可用」）** | 底层 `native/mac-capture` 依赖 macOS 14+ `ScreenCaptureKit`。Windows 用户请使用系统截图工具 / OBS 等录制后，通过「导入素材」加入时间轴。托盘菜单与拍演示弹窗均已如实降级，不报错崩溃。 |
| 系统免费朗读（`system_say`） | **不可用（设置页禁用并提示「仅 macOS 可用」）** | 底层依赖 macOS `/usr/bin/say`。Windows 设置页空态与新建表单默认引导配置云端配音（豆包、阿里百炼、MiniMax、ElevenLabs、OpenAI 兼容、Azure、Fish Audio、Google 等）或本地 MCP 语音；也可直接使用工作台麦克风自录口播。 |
| 硬件加速 MP4 导出 | **优先 `h264_mf`，失败自动回退 `mpeg4`** | Windows 上优先试编码 1 帧 Media Foundation `h264_mf`（按分辨率设 6M/10M/24M 码率）；若当前机器或虚拟机缺少 H.264 MFT 会话，自动回退纯 LGPL `mpeg4` 编码器，不影响正常成片导出。 |
| macOS 专属系统集成（Dock 图标跳动、隐藏内嵌标题栏） | **自动跳过，使用 Windows 原生窗口栏与彩色托盘图标** | 托盘使用彩色 `tray-win.png`（不调用 macOS `setTemplateImage`），保留后台常驻托盘与原生桌面通知能力。 |
| 自动静默安装更新 | **暂不支持（`canAutoInstall: false`）** | 当前产物未签名，发现新版本后由用户手动下载安装。 |
