#!/usr/bin/env bash
# Apple Silicon 本机构建。全部非系统动态库与工作器同目录，移动或离线使用无需 Homebrew。
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly TARGET="darwin-arm64"
source "${SCRIPT_DIR}/speech-runtime-common.sh"

if [[ "$(uname -s)" != Darwin || "$(uname -m)" != arm64 ]]; then
  echo '仅支持在 macOS arm64 上构建本地语音运行库。' >&2
  exit 1
fi
require_tools clang++ shasum otool nm install_name_tool codesign
prepare_runtime osx-arm64-shared-lib "${SHERPA_MAC_SHA256}"

cp "${LIB_DIR}"/{libsherpa-onnx-c-api,libonnxruntime}.dylib "${STAGE_DIR}/"
# 上游两库已有 @loader_path 搜索路径。固定库标识和导入项后必须重签，否则 arm64 无法加载。
install_name_tool -id @loader_path/libonnxruntime.dylib "${STAGE_DIR}/libonnxruntime.dylib"
install_name_tool -id @loader_path/libsherpa-onnx-c-api.dylib \
  -change @rpath/libonnxruntime.dylib @loader_path/libonnxruntime.dylib \
  "${STAGE_DIR}/libsherpa-onnx-c-api.dylib"
for lib in "${STAGE_DIR}"/*.dylib; do codesign --force --sign - "${lib}"; done

clang++ -std=c++17 -O2 -arch arm64 -mmacosx-version-min=13.0 -Wl,-rpath,@loader_path \
  -I"${WORK_DIR}" "${WORKER_SRC}" -L"${STAGE_DIR}" -lsherpa-onnx-c-api \
  -o "${STAGE_DIR}/linetest-speech-worker"
publish_runtime --platform darwin --arch arm64
