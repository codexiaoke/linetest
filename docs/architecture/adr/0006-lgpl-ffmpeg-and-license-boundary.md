# ADR-0006：纯 LGPL 随包 FFmpeg 与开源许可红线

- **状态**：已采纳
- **日期**：2026-12-06
- **涉及模块**：`scripts/build-ffmpeg-lgpl*.sh`、`scripts/verify-ffmpeg-bundle.mjs`、`scripts/bundle-acp-adapters.mjs`、`scripts/lib/bundle-builtin-worker.mjs`

## 背景与问题

Linetest 自研代码以 MIT 许可发布，允许社区和商业用户自由修改与再分发。然而视频处理生态中常见的默认 FFmpeg 发行包（如 Homebrew `ffmpeg`）往往启用了 `--enable-gpl`（x264/x265）或 `--enable-nonfree`，随包分发会触发 GPL 传染或违反再分发条款；部分前端动效与布局库（Remotion、GSAP、`elkjs`）也存在商业限制或 GPL 选项。

## 决策

- 自建可复现的纯 LGPL FFmpeg 构建链路（`--disable-gpl --disable-nonfree --disable-version3 --disable-autodetect`），仅链接系统原生硬件编码器（macOS VideoToolbox / Windows Media Foundation `h264_mf`）、zlib 与 BSD-2-Clause `dav1d` AV1 解码器。
- 打包前由 `scripts/verify-ffmpeg-bundle.mjs` 自动校验许可证输出、构建标志及 Mach-O / PE 动态库导入表，发现任何 GPL/nonfree 或非系统动态依赖立即中止打包。
- 随包内置导演由 `scripts/lib/bundle-builtin-worker.mjs`（由 `scripts/bundle-acp-adapters.mjs` 统一触发）将精确版本的 `@earendil-works/pi-ai` 与 `@earendil-works/pi-agent-core` 打包为独立 `utilityProcess` 单文件 Worker（剥离 AWS / GCP 云 SDK，零 GPL / Mbed TLS / `quickjs-wasi` 豁免），逐包核验所有打包依赖并自动生成 `THIRD_PARTY_NOTICES.txt`。
- 明确禁止引入 Remotion、GSAP、`elkjs`、`waveform-data` 及受限商业适配器随包分发。

## 考虑过的备选方案

1. **要求用户自行安装 Homebrew FFmpeg**：安装门槛高，且无法在随包构建层面保证许可证合规与编解码行为一致。
2. **将主项目改为 GPL-3.0**：与项目定位的开放商用 MIT 生态相冲突。

## 影响与守卫

- **正向收益**：开箱即用、许可证边界清晰、零 GPL 传染风险。
- **成本与权衡**：跨平台构建需维护 macOS 与 Linux-MinGW Windows 两套静态编译脚本，并保留 WebCodecs 离屏导出作为无 FFmpeg 兜底。
- **自动化守卫**：`scripts/verify-ffmpeg-bundle.mjs`、`scripts/lib/bundle-builtin-worker.mjs`、`apps/desktop/src/main/agent/__tests__/builtin-worker.test.ts` 与运行时 `ffmpeg` 许可证检测逻辑。
