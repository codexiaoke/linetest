#!/usr/bin/env bash
# Windows x64 可用 MSVC x64 开发者环境的 Git Bash，或用 LLVM-MinGW 在其他平台交叉编译。
# 使用静态 CRT / libc++，避免分发额外运行时 DLL 和 GPL 工具链运行库。
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly TARGET="win32-x64"
source "${SCRIPT_DIR}/speech-runtime-common.sh"

if command -v cl.exe >/dev/null; then
  require_tools cl.exe
else
  require_tools x86_64-w64-mingw32-clang++
fi
if ! command -v shasum >/dev/null; then require_tools sha256sum; fi
prepare_runtime win-x64-shared-MT-Release-lib "${SHERPA_WIN_SHA256}"
cp "${LIB_DIR}"/{sherpa-onnx-c-api,onnxruntime,onnxruntime_providers_shared}.dll "${STAGE_DIR}/"

(
  cd "${WORK_DIR}"
  if command -v cl.exe >/dev/null; then
    cl.exe -nologo -std:c++17 -O2 -EHsc -MT -utf-8 -DSHERPA_ONNX_BUILD_SHARED_LIBS -I. \
      "${WORKER_SRC}" "${LIB_DIR}/sherpa-onnx-c-api.lib" -Festage/linetest-speech-worker.exe -link -MACHINE:X64
  else
    x86_64-w64-mingw32-clang++ -std=c++17 -O2 -static -DSHERPA_ONNX_BUILD_SHARED_LIBS -I. \
      "${WORKER_SRC}" "${LIB_DIR}/sherpa-onnx-c-api.lib" -o stage/linetest-speech-worker.exe
  fi
)
publish_runtime --platform win32 --arch x64
