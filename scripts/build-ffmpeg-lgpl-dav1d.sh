#!/usr/bin/env bash
# 仅供两个随包构建脚本引用。唯一第三方解码器使用已校验的上游源码与独占静态安装目录。
readonly DAV1D_VERSION=1.5.5
readonly DAV1D_SHA256=ca96b1d0ba3f01f55de7231d775892b64994ba061aaeeaaa4f662a390b3abf9e
readonly DAV1D_URL="https://download.videolan.org/pub/videolan/dav1d/${DAV1D_VERSION}/dav1d-${DAV1D_VERSION}.tar.xz"

build_static_dav1d() {
  local src="${WORK_DIR}/dav1d-${DAV1D_VERSION}"
  local prefix="${WORK_DIR}/static"
  local args=(--wrap-mode=nodownload)
  for cmd in meson ninja pkg-config; do
    command -v "${cmd}" >/dev/null || { echo "缺少 dav1d 构建工具：${cmd}" >&2; return 1; }
  done
  curl -fL --retry 3 --retry-delay 2 -o "${WORK_DIR}/dav1d.tar.xz" "${DAV1D_URL}"
  if [[ "$(ffmpeg_sha256_file "${WORK_DIR}/dav1d.tar.xz")" != "${DAV1D_SHA256}" ]]; then
    echo 'dav1d 源码包 SHA-256 校验失败' >&2
    return 1
  fi
  tar -xf "${WORK_DIR}/dav1d.tar.xz" -C "${WORK_DIR}"
  if [[ -n "${CROSS_PREFIX:-}" ]]; then
    args+=(--cross-file "${src}/package/crossfiles/x86_64-w64-mingw32.meson")
  else
    export MACOSX_DEPLOYMENT_TARGET="${MACOS_MIN_VERSION}"
  fi
  meson setup "${WORK_DIR}/dav1d-build" "${src}" "${args[@]}" \
    --prefix="${prefix}" --libdir=lib --default-library=static --buildtype=release \
    -Denable_tools=false -Denable_tests=false -Dxxhash_muxer=disabled
  ninja -C "${WORK_DIR}/dav1d-build" install
  test -s "${prefix}/lib/libdav1d.a"
  # 不读宿主的 .pc，避免发现其他库或将 Homebrew 动态库混入产物。
  export PKG_CONFIG_PATH='' PKG_CONFIG_LIBDIR="${prefix}/lib/pkgconfig"
  unset PKG_CONFIG_SYSROOT_DIR
  mkdir -p "${STAGE_DIR}"
  { echo "dav1d ${DAV1D_VERSION} (BSD-2-Clause)"; cat "${src}/COPYING"; } >"${STAGE_DIR}/THIRD_PARTY_NOTICES.txt"
}
