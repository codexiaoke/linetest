#!/usr/bin/env bash
# 可复现的纯 LGPL-2.1 FFmpeg (macOS arm64) 本地构建脚本。
#
# 许可证红线：
# - 仅启用 LGPL-2.1 及系统框架（VideoToolbox / AudioToolbox / 系统 zlib）；
# - 严禁传入 --enable-gpl、--enable-nonfree、--enable-version3；
# - 除静态 dav1d (BSD-2-Clause) 外，严禁链接第三方编解码库（x264/x265/fdk-aac/openh264/libvpx 等）或 Homebrew 动态库；
# - 最低 macOS 部署版本为 13.0，与 apps/desktop 当前锁定的 Electron 45.6.1 一致（LSMinimumSystemVersion=13.0）。

set -euo pipefail

readonly MACOS_MIN_VERSION="13.0"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
VENDOR_DIR="${REPO_ROOT}/apps/desktop/vendor/ffmpeg/darwin-arm64"

# shellcheck source=scripts/ffmpeg-source-common.sh
source "${SCRIPT_DIR}/ffmpeg-source-common.sh"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "错误：当前脚本仅支持在 macOS 上构建 darwin-arm64 产物。" >&2
  exit 1
fi

if [[ "$(uname -m)" != "arm64" ]]; then
  echo "错误：当前仅支持 Apple Silicon (arm64) 本机构建，检测到架构：$(uname -m)。" >&2
  exit 1
fi

for cmd in clang make curl tar shasum otool node; do
  if ! command -v "${cmd}" >/dev/null 2>&1; then
    echo "错误：缺少必需工具 ${cmd}，请先确认 Xcode Command Line Tools 与 Node 环境可用。" >&2
    exit 1
  fi
done

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/linetest-ffmpeg-build.XXXXXX")"
cleanup() {
  rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

SRC_DIR="${WORK_DIR}/ffmpeg-${FFMPEG_VERSION}"
BUILD_DIR="${WORK_DIR}/build"
STAGE_DIR="${WORK_DIR}/stage"

source "${SCRIPT_DIR}/build-ffmpeg-lgpl-dav1d.sh"
ffmpeg_download_and_verify_source "${WORK_DIR}"
build_static_dav1d

# 固定纯 LGPL-2.1 配置参数数组：
# - --disable-autodetect 禁止自动发现并动态链接任何第三方/Homebrew 库；
# - 仅向 pkg-config 开放静态 dav1d；
# - 仅显式开启系统线程、系统 zlib（PNG 编解码及 MOV/MKV 压缩头）以及 Apple VideoToolbox/AudioToolbox 系统框架；
# - 静态链接 FFmpeg 自身库，关闭 ffplay、文档、调试符号、网络协议及非必需设备，仅保留 file/pipe/fd 协议与 lavfi 输入设备（用于硬件编码器探测）。
#   FFmpeg 9 起把 `-i -`（标准输入）解析为 fd: 协议，导出与抽帧经 stdin/stdout 传帧，缺少 fd 会导致导出报 Protocol not found。
CONFIGURE_ARGS=(
  "--prefix=/usr/local"
  "--arch=arm64"
  "--target-os=darwin"
  "--cc=/usr/bin/clang"
  "--cxx=/usr/bin/clang++"
  "--pkg-config=pkg-config"
  "--pkg-config-flags=--static"
  "--enable-libdav1d"
  "--disable-gpl"
  "--disable-nonfree"
  "--disable-version3"
  "--disable-autodetect"
  "--enable-static"
  "--disable-shared"
  "--enable-ffmpeg"
  "--enable-ffprobe"
  "--disable-ffplay"
  "--disable-doc"
  "--disable-htmlpages"
  "--disable-manpages"
  "--disable-podpages"
  "--disable-txtpages"
  "--disable-debug"
  "--disable-network"
  "--disable-protocols"
  "--enable-protocol=file"
  "--enable-protocol=pipe"
  "--enable-protocol=fd"
  "--disable-devices"
  "--enable-indev=lavfi"
  "--enable-pthreads"
  "--enable-zlib"
  "--enable-videotoolbox"
  "--enable-audiotoolbox"
  "--extra-cflags=-arch arm64 -mmacosx-version-min=${MACOS_MIN_VERSION}"
  "--extra-ldflags=-arch arm64 -mmacosx-version-min=${MACOS_MIN_VERSION}"
)

echo "==> [4/6] 配置与编译 FFmpeg ${FFMPEG_VERSION}（darwin-arm64, macOS >= ${MACOS_MIN_VERSION}）"
mkdir -p "${BUILD_DIR}"
pushd "${BUILD_DIR}" >/dev/null
"${SRC_DIR}/configure" "${CONFIGURE_ARGS[@]}"
JOBS="$(sysctl -n hw.ncpu 2>/dev/null || echo 4)"
make -j"${JOBS}"
popd >/dev/null

echo "==> [5/6] 整理产物到暂存目录并原子落盘至 ${VENDOR_DIR}"
mkdir -p "${STAGE_DIR}"
cp "${BUILD_DIR}/ffmpeg" "${STAGE_DIR}/ffmpeg"
cp "${BUILD_DIR}/ffprobe" "${STAGE_DIR}/ffprobe"
chmod 755 "${STAGE_DIR}/ffmpeg" "${STAGE_DIR}/ffprobe"
cp "${SRC_DIR}/COPYING.LGPLv2.1" "${STAGE_DIR}/LICENSE.md"

BUILD_DATE_UTC="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
CONFIGURE_DISPLAY="$(printf '%q ' "${CONFIGURE_ARGS[@]}")"
CONFIGURE_DISPLAY="${CONFIGURE_DISPLAY% }"

cat >"${STAGE_DIR}/BUILD-INFO.txt" <<EOF
FFmpeg Version: ${FFMPEG_VERSION}
License: LGPL-2.1-or-later (no --enable-gpl, no --enable-nonfree, no --enable-version3)
Target Platform: darwin-arm64 (macOS >= ${MACOS_MIN_VERSION}, matching Electron 45 LSMinimumSystemVersion)
Build Date (UTC): ${BUILD_DATE_UTC}
Source URL: ${FFMPEG_URL}
Source SHA-256: ${FFMPEG_SHA256}
dav1d: ${DAV1D_VERSION} (static, BSD-2-Clause)
dav1d Source: ${DAV1D_URL}
dav1d SHA-256: ${DAV1D_SHA256}
PGP Signature URL: ${FFMPEG_ASC_URL}
PGP Key Fingerprint: ${FFMPEG_GPG_FINGERPRINT}
Configure Flags: ${CONFIGURE_DISPLAY}
How to Obtain Source Code:
  Download the exact unmodified upstream source tarball from ${FFMPEG_URL}
  and verify its SHA-256 digest (${FFMPEG_SHA256}), or run \`pnpm build:ffmpeg\`
  with \`scripts/build-ffmpeg-lgpl.sh\` from the Linetest repository.
EOF

mkdir -p "$(dirname "${VENDOR_DIR}")"
rm -rf "${VENDOR_DIR}"
mv "${STAGE_DIR}" "${VENDOR_DIR}"

echo "==> [6/6] 执行产物自检"
# 6.1 复用打包前闸门校验横幅（拒绝 gpl/nonfree/version3）、otool -L 仅系统库、LICENSE.md 与 BUILD-INFO.txt
node "${SCRIPT_DIR}/verify-ffmpeg-bundle.mjs" "${VENDOR_DIR}"

# 6.2 直接通过应用内置的 verifyFfmpegLicenseBanner 复核两个二进制的 -version 横幅
node --input-type=module -e '
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
const { verifyFfmpegLicenseBanner } = await import(pathToFileURL(process.argv[1]).href);
for (const bin of ["ffmpeg", "ffprobe"]) {
  const out = execFileSync(`${process.argv[2]}/${bin}`, ["-version"], { encoding: "utf8" });
  verifyFfmpegLicenseBanner(out, bin);
}
' "${REPO_ROOT}/apps/desktop/src/main/infra/media/ffmpeg-license.ts" "${VENDOR_DIR}"

# 6.3 校验必需编码器、滤镜与解码器
ENCODERS_OUT="$("${VENDOR_DIR}/ffmpeg" -hide_banner -encoders)"
for enc in h264_videotoolbox mpeg4 aac png pcm_f32le; do
  if ! grep -Eq "^[[:space:]]*[VASFXBD.]{6}[[:space:]]+${enc}([[:space:]]|$)" <<<"${ENCODERS_OUT}"; then
    echo "错误：ffmpeg -encoders 缺少必需编码器：${enc}" >&2
    exit 1
  fi
done

FILTERS_OUT="$("${VENDOR_DIR}/ffmpeg" -hide_banner -filters)"
for flt in loudnorm ebur128 alimiter aresample atrim aeval aformat aloop volume adelay amix settb showinfo scale setpts fps color; do
  if ! grep -Eq "^[[:space:]]*[T.][S.][C.]?[[:space:]]+${flt}[[:space:]]" <<<"${FILTERS_OUT}"; then
    echo "错误：ffmpeg -filters 缺少必需滤镜：${flt}" >&2
    exit 1
  fi
done

DECODERS_OUT="$("${VENDOR_DIR}/ffmpeg" -hide_banner -decoders)"
for dec in h264 hevc prores vp9 libdav1d png aac mp3; do
  if ! grep -Eq "^[[:space:]]*[VASFXBD.]{6}[[:space:]]+${dec}([[:space:]]|$)" <<<"${DECODERS_OUT}"; then
    echo "错误：ffmpeg -decoders 缺少必需解码器：${dec}" >&2
    exit 1
  fi
done

# 6.4 标准输入/输出管道冒烟：导出与抽帧以 `-i -` 读取 stdin 帧流、以 `-` 写 stdout，必须真实可用。
PIPE_SMOKE_OUT="$(mktemp "${WORK_DIR}/pipe-smoke.XXXXXX").mp4"
if ! "${VENDOR_DIR}/ffmpeg" -hide_banner -loglevel error -f lavfi -i testsrc2=size=320x180:rate=30 \
    -frames:v 3 -c:v png -f image2pipe - \
  | "${VENDOR_DIR}/ffmpeg" -hide_banner -loglevel error -y -f image2pipe -c:v png -i - \
    -c:v mpeg4 "${PIPE_SMOKE_OUT}"; then
  echo "错误：标准输入/输出管道冒烟失败（检查 pipe/fd 协议是否启用）" >&2
  exit 1
fi

echo "自检全部通过：编码器（h264_videotoolbox/mpeg4/aac/png/pcm_f32le）、滤镜（loudnorm 等）、解码器（h264/hevc/prores/vp9 等）与动态库依赖均合规。"
ls -lh "${VENDOR_DIR}"
