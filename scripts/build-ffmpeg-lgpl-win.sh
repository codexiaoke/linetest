#!/usr/bin/env bash
# 可复现的纯 LGPL-2.1 FFmpeg (Windows x64) MinGW 交叉编译脚本（运行于 Linux + mingw-w64）。
#
# 许可证红线：
# - 仅启用 LGPL-2.1 与 Windows 系统 API（Media Foundation / w32threads / 静态 zlib）；
# - 严禁传入 --enable-gpl、--enable-nonfree、--enable-version3；
# - 除静态 dav1d (BSD-2-Clause) 外，严禁链接第三方编解码库（x264/x265/fdk-aac/openh264/libvpx 等）或 MinGW 运行时 DLL；
# - 产物仅允许导入 Windows 系统 DLL，出现 libwinpthread / libgcc_s / libstdc++ / zlib1 等即失败。

set -euo pipefail

readonly CROSS_PREFIX="x86_64-w64-mingw32-"
readonly TARGET_TRIPLET="win32-x64"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
VENDOR_DIR="${LINETEST_FFMPEG_OUT_DIR:-${REPO_ROOT}/apps/desktop/vendor/ffmpeg/${TARGET_TRIPLET}}"

# shellcheck source=scripts/ffmpeg-source-common.sh
source "${SCRIPT_DIR}/ffmpeg-source-common.sh"

for cmd in gcc "${CROSS_PREFIX}gcc" "${CROSS_PREFIX}objdump" make nasm curl tar; do
  if ! command -v "${cmd}" >/dev/null 2>&1; then
    echo "错误：缺少必需交叉编译工具 ${cmd}，请先安装 gcc、mingw-w64、make、nasm、curl、tar、xz-utils。" >&2
    exit 1
  fi
done

# 仅允许 Windows 系统内置 DLL（不区分大小写），按用途分组并注明理由：
# - 核心运行时与 CRT：kernel32/kernelbase/ntdll/msvcrt/ucrtbase/api-ms-win-crt-*/api-ms-win-core-*
# - 系统安全、注册表、加密随机数与进程辅助：advapi32/sechost/bcrypt/bcryptprimitives/crypt32/ncrypt/psapi/version/userenv
# - 窗口、COM、外壳与路径处理：user32/gdi32/ole32/oleaut32/combase/rpcrt4/shell32/shlwapi/propsys
# - 多媒体与 Media Foundation（h264_mf 硬件/系统编码器）：mf/mfplat/mfreadwrite/mfuuid/strmiids/winmm/avrt/dxva2/d3d11/dxgi/evr
# - 套接字基础（即使禁用网络，部分 MinGW/CRT 路径或时间函数可能引用）：ws2_32/iphlpapi
is_allowed_windows_system_dll() {
  local dll_lower
  dll_lower="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"
  case "${dll_lower}" in
    api-ms-win-crt-*.dll | api-ms-win-core-*.dll | ext-ms-win-*.dll)
      return 0
      ;;
    kernel32.dll | kernelbase.dll | ntdll.dll | msvcrt.dll | ucrtbase.dll | \
    advapi32.dll | sechost.dll | bcrypt.dll | bcryptprimitives.dll | crypt32.dll | ncrypt.dll | \
    user32.dll | gdi32.dll | ole32.dll | oleaut32.dll | combase.dll | rpcrt4.dll | \
    shell32.dll | shlwapi.dll | propsys.dll | version.dll | psapi.dll | userenv.dll | \
    mf.dll | mfplat.dll | mfreadwrite.dll | mfuuid.dll | strmiids.dll | winmm.dll | \
    avrt.dll | dxva2.dll | d3d11.dll | dxgi.dll | evr.dll | ws2_32.dll | iphlpapi.dll)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/linetest-ffmpeg-win-build.XXXXXX")"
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

# 探测交叉编译环境是否存在静态 libz.a（如 Ubuntu 的 libz-mingw-w64-dev），
# 优先静态链接以启用 PNG 编解码（供导出回退管道使用）且不引入 zlib1.dll。
ZLIB_FLAG="--disable-zlib"
ZLIB_STATUS="disabled"
STATIC_LIBZ_PATH="$("${CROSS_PREFIX}gcc" -print-file-name=libz.a 2>/dev/null || true)"
if [[ -n "${STATIC_LIBZ_PATH}" && -f "${STATIC_LIBZ_PATH}" ]]; then
  ZLIB_FLAG="--enable-zlib"
  ZLIB_STATUS="static (${STATIC_LIBZ_PATH})"
else
  echo "提示：未检测到静态 libz.a，将关闭 zlib（PNG 回退管道不可用，原始 BGRA 管道与 MP4 导出不受影响）。"
fi

# 固定纯 LGPL-2.1 交叉编译配置参数：
# - --disable-autodetect 禁止自动发现，pkg-config 仅可见静态 dav1d；
# - --enable-w32threads --disable-pthreads 使用 Windows 原生线程，避免依赖 libwinpthread-1.dll；
# - --enable-mediafoundation 启用 Windows 系统 Media Foundation（提供 h264_mf 编码器，符合 LGPL）；
# - --extra-ldflags 中的 -static -static-libgcc -static-libstdc++ 使 MinGW 运行时与静态 zlib 全部内联进可执行文件，
#   同时 Windows 系统 DLL 仍通过 MinGW 导入库（libkernel32.a / libmfplat.a 等）正常动态链接；
# - 仅保留 file / pipe / fd 协议（FFmpeg 9 把 `-i -` 解析为 fd: 协议）与 lavfi 输入设备。
CONFIGURE_ARGS=(
  "--prefix=/usr/local"
  "--enable-cross-compile"
  "--arch=x86_64"
  "--target-os=mingw32"
  "--cross-prefix=${CROSS_PREFIX}"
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
  "--enable-w32threads"
  "--disable-pthreads"
  "--enable-mediafoundation"
  "${ZLIB_FLAG}"
  "--extra-ldflags=-static -static-libgcc -static-libstdc++ -Wl,--nxcompat -Wl,--dynamicbase"
)

MINGW_GCC_VERSION="$("${CROSS_PREFIX}gcc" --version | head -n 1)"
NASM_VERSION="$(nasm -v | head -n 1)"

echo "==> [4/6] 配置与交叉编译 FFmpeg ${FFMPEG_VERSION}（${TARGET_TRIPLET}, zlib=${ZLIB_STATUS}）"
mkdir -p "${BUILD_DIR}"
pushd "${BUILD_DIR}" >/dev/null
"${SRC_DIR}/configure" "${CONFIGURE_ARGS[@]}"
JOBS="$(nproc 2>/dev/null || echo 4)"
make -j"${JOBS}"
popd >/dev/null

echo "==> [5/6] 整理产物到暂存目录并原子落盘至 ${VENDOR_DIR}"
mkdir -p "${STAGE_DIR}"
cp "${BUILD_DIR}/ffmpeg.exe" "${STAGE_DIR}/ffmpeg.exe"
cp "${BUILD_DIR}/ffprobe.exe" "${STAGE_DIR}/ffprobe.exe"
chmod 755 "${STAGE_DIR}/ffmpeg.exe" "${STAGE_DIR}/ffprobe.exe"
cp "${SRC_DIR}/COPYING.LGPLv2.1" "${STAGE_DIR}/LICENSE.md"

BUILD_DATE_UTC="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
CONFIGURE_DISPLAY="$(printf '%q ' "${CONFIGURE_ARGS[@]}")"
CONFIGURE_DISPLAY="${CONFIGURE_DISPLAY% }"

cat >"${STAGE_DIR}/BUILD-INFO.txt" <<EOF
FFmpeg Version: ${FFMPEG_VERSION}
License: LGPL-2.1-or-later (no --enable-gpl, no --enable-nonfree, no --enable-version3)
Target Platform: ${TARGET_TRIPLET} (Windows x64, Media Foundation enabled, static MinGW runtime)
Toolchain: ${MINGW_GCC_VERSION} | ${NASM_VERSION}
Zlib: ${ZLIB_STATUS}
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
  and verify its SHA-256 digest (${FFMPEG_SHA256}), or run
  \`bash scripts/build-ffmpeg-lgpl-win.sh\` from the Linetest repository on Linux with mingw-w64.
EOF

mkdir -p "$(dirname "${VENDOR_DIR}")"
rm -rf "${VENDOR_DIR}"
mv "${STAGE_DIR}" "${VENDOR_DIR}"

echo "==> [6/6] 执行产物自检（配置开关、编码器/滤镜/解码器与 PE 导入 DLL 白名单）"

# 6.1 检查配置产物 ffbuild/config.mak 与 config.h，确保严禁 GPL / nonfree / version3。
CONFIG_MAK="${BUILD_DIR}/ffbuild/config.mak"
CONFIG_H="${BUILD_DIR}/config.h"
for forbidden in CONFIG_GPL CONFIG_NONFREE CONFIG_VERSION3; do
  if grep -Eq "^${forbidden}=yes$" "${CONFIG_MAK}"; then
    echo "错误：ffbuild/config.mak 启用了禁止的许可证开关：${forbidden}" >&2
    exit 1
  fi
  if grep -Eq "^#define[[:space:]]+${forbidden}[[:space:]]+1$" "${CONFIG_H}"; then
    echo "错误：config.h 启用了禁止的许可证开关：${forbidden}" >&2
    exit 1
  fi
done
if grep -Eq -- '--enable-(gpl|nonfree|version3)\b' "${CONFIG_H}"; then
  echo "错误：config.h 中的 FFMPEG_CONFIGURATION 包含禁止的许可证参数。" >&2
  exit 1
fi

# 6.2 校验必需编码器、滤镜、解码器与协议均已在 config_components.h / config.h 中启用。
CONFIG_COMPONENTS_H="${BUILD_DIR}/config_components.h"
require_config_macro() {
  local macro="$1"
  local label="$2"
  if ! grep -Eq "^#define[[:space:]]+${macro}[[:space:]]+1$" "${CONFIG_COMPONENTS_H}" "${CONFIG_H}"; then
    echo "错误：FFmpeg 构建缺少必需组件：${label} (${macro})" >&2
    exit 1
  fi
}

for enc in H264_MF MPEG4 AAC PCM_F32LE; do
  require_config_macro "CONFIG_${enc}_ENCODER" "encoder ${enc}"
done
if [[ "${ZLIB_FLAG}" == "--enable-zlib" ]]; then
  require_config_macro "CONFIG_PNG_ENCODER" "encoder PNG"
  require_config_macro "CONFIG_PNG_DECODER" "decoder PNG"
fi
for flt in LOUDNORM EBUR128 ALIMITER ARESAMPLE ATRIM AEVAL AFORMAT ALOOP VOLUME ADELAY AMIX SETTB SHOWINFO SCALE SETPTS FPS COLOR; do
  require_config_macro "CONFIG_${flt}_FILTER" "filter ${flt}"
done
for dec in H264 HEVC PRORES VP9 LIBDAV1D AAC MP3; do
  require_config_macro "CONFIG_${dec}_DECODER" "decoder ${dec}"
done
for proto in FILE PIPE FD; do
  require_config_macro "CONFIG_${proto}_PROTOCOL" "protocol ${proto}"
done
require_config_macro "CONFIG_LAVFI_INDEV" "indev LAVFI"
require_config_macro "HAVE_W32THREADS" "w32threads"
require_config_macro "CONFIG_MEDIAFOUNDATION" "mediafoundation"
if grep -Eq "^#define[[:space:]]+HAVE_PTHREADS[[:space:]]+1$" "${CONFIG_H}"; then
  echo "错误：config.h 启用了 HAVE_PTHREADS（可能引入 libwinpthread-1.dll），必须使用 w32threads。" >&2
  exit 1
fi

# 6.3 检查 PE 导入表，严禁出现 MinGW 运行时 DLL 或任何第三方非系统 DLL。
for bin in ffmpeg.exe ffprobe.exe; do
  BIN_PATH="${VENDOR_DIR}/${bin}"
  mapfile -t IMPORTED_DLLS < <(
    "${CROSS_PREFIX}objdump" -p "${BIN_PATH}" \
      | awk '/^[[:space:]]*DLL Name:[[:space:]]+/ { print $3 }' \
      | sort -u
  )
  if [[ "${#IMPORTED_DLLS[@]}" -eq 0 ]]; then
    echo "错误：无法从 ${bin} 读取任何 PE 导入 DLL（objdump -p 输出为空）。" >&2
    exit 1
  fi
  echo "${bin} 导入 DLL：${IMPORTED_DLLS[*]}"
  DISALLOWED=()
  for dll in "${IMPORTED_DLLS[@]}"; do
    if ! is_allowed_windows_system_dll "${dll}"; then
      DISALLOWED+=("${dll}")
    fi
  done
  if [[ "${#DISALLOWED[@]}" -gt 0 ]]; then
    echo "错误：${bin} 导入了不允许的非系统 DLL：${DISALLOWED[*]}" >&2
    exit 1
  fi
done

echo "自检全部通过：纯 LGPL-2.1 配置、必需组件（h264_mf/mpeg4/aac/loudnorm 等）与 Windows 系统 DLL 依赖均合规。"
ls -lh "${VENDOR_DIR}"
