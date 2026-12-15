#!/usr/bin/env bash
# 仅接受已复核的上游发行包。轻量 lib 包不带头文件与许可证，必须从同一标签单独锁定。
readonly SHERPA_ONNX_VERSION="2.0.4"
readonly SHERPA_SOURCE="https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v${SHERPA_ONNX_VERSION}"
readonly SHERPA_RELEASE="https://github.com/k2-fsa/sherpa-onnx/releases/download/v${SHERPA_ONNX_VERSION}"
readonly SHERPA_MAC_SHA256="9a4eed2cc5315d1de1edd5bba8c826605f1c2e319410c50c900f1b5df172751c"
readonly SHERPA_WIN_SHA256="895a0160132486804490370626028fc97eac9c2fa3fcf6284b838ebbe4d15050"
readonly SHERPA_HEADER_SHA256="584fab7e0a2e5efc2655fcf181f5949bf2fb506fbec0994c042cdf57b3ed277b"
readonly SHERPA_LICENSE_SHA256="cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"
readonly REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
readonly WORKER_SRC="${REPO_ROOT}/native/speech-worker/speech_worker.cpp"
readonly VENDOR_DIR="${REPO_ROOT}/apps/desktop/vendor/speech-runtime/${TARGET}"

require_tools() {
  local cmd
  for cmd in curl tar node "$@"; do
    command -v "${cmd}" >/dev/null || { echo "缺少必需工具 ${cmd}" >&2; return 1; }
  done
}

fetch_verified() {
  local url="$1" path="$2" expected="$3" actual
  curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 -o "${path}" "${url}"
  if command -v shasum >/dev/null; then
    actual="$(shasum -a 256 <"${path}" | awk '{print $1}')"
  else
    actual="$(sha256sum <"${path}" | awk '{print $1}')"
  fi
  if [[ "${actual}" != "${expected}" ]]; then
    echo "SHA-256 校验失败 ${url}，得到 ${actual}，预期 ${expected}" >&2
    return 1
  fi
  echo "${url##*/} SHA-256 匹配 ${actual}"
}

cleanup() {
  rm -rf "${WORK_DIR}"
}

prepare_runtime() {
  local name="sherpa-onnx-v${SHERPA_ONNX_VERSION}-$1" digest="$2"
  local url="${SHERPA_RELEASE}/${name}.tar.bz2"
  mkdir -p "$(dirname "${VENDOR_DIR}")"
  WORK_DIR="$(mktemp -d "${VENDOR_DIR}.build.XXXXXX")"
  trap cleanup EXIT
  STAGE_DIR="${WORK_DIR}/stage"
  LIB_DIR="${WORK_DIR}/${name}/lib"
  mkdir -p "${STAGE_DIR}" "${WORK_DIR}/sherpa-onnx/c-api"
  fetch_verified "${url}" "${WORK_DIR}/runtime.tar.bz2" "${digest}"
  tar -xjf "${WORK_DIR}/runtime.tar.bz2" -C "${WORK_DIR}"
  fetch_verified "${SHERPA_SOURCE}/sherpa-onnx/c-api/c-api.h" \
    "${WORK_DIR}/sherpa-onnx/c-api/c-api.h" "${SHERPA_HEADER_SHA256}"
  fetch_verified "${SHERPA_SOURCE}/LICENSE" "${STAGE_DIR}/LICENSE" "${SHERPA_LICENSE_SHA256}"
  tr -d '\r' <"${SCRIPT_DIR}/speech-runtime-notices.txt" >"${STAGE_DIR}/THIRD_PARTY_NOTICES.txt"
  cat >"${STAGE_DIR}/BUILD-INFO.txt" <<INFO
sherpa-onnx ${SHERPA_ONNX_VERSION} (Apache-2.0)
onnxruntime 1.28.2 (MIT)
GPL-free: no GPL, LGPL or AGPL components
Target: ${TARGET}
Source: ${url}
SHA-256: ${digest}
C API header SHA-256: ${SHERPA_HEADER_SHA256}
INFO
}

# 先检查暂存目录，失败时保留可用旧包。暂存与目标在同一文件系统。
publish_runtime() {
  node "${SCRIPT_DIR}/verify-speech-runtime.mjs" "${STAGE_DIR}" "$@"
  if [[ -e "${VENDOR_DIR}" ]]; then
    mv "${VENDOR_DIR}" "${WORK_DIR}/previous"
  fi
  if ! mv "${STAGE_DIR}" "${VENDOR_DIR}"; then
    if [[ -d "${WORK_DIR}/previous" ]]; then mv "${WORK_DIR}/previous" "${VENDOR_DIR}"; fi
    return 1
  fi
  echo "已生成 ${VENDOR_DIR}"
}
