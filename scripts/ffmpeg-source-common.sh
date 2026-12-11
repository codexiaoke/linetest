#!/usr/bin/env bash
# 随包纯 LGPL-2.1 FFmpeg 源码下载与完整性校验公共片段（供 macOS 与 Windows 交叉编译脚本共用）。
#
# 安全与可复现约束：
# - 固定上游 FFmpeg 版本号、tarball SHA-256、官方 PGP 公钥 SHA-256 与指纹；
# - GPG 签名校验在临时无状态目录中完成，不读写宿主默认 ~/.gnupg；
# - 源码包内必须存在 COPYING.LGPLv2.1，缺失即中止构建。

readonly FFMPEG_VERSION="9.1"
readonly FFMPEG_TARBALL="ffmpeg-${FFMPEG_VERSION}.tar.xz"
readonly FFMPEG_URL="https://ffmpeg.org/releases/${FFMPEG_TARBALL}"
readonly FFMPEG_ASC_URL="${FFMPEG_URL}.asc"
readonly FFMPEG_SHA256="1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433"
readonly FFMPEG_GPG_KEY_URL="https://ffmpeg.org/ffmpeg-devel.asc"
readonly FFMPEG_GPG_KEY_SHA256="397b3becedcd5a98769967ff1ff8501ddc89f8368b8f766e4701377d7dbaabe5"
readonly FFMPEG_GPG_FINGERPRINT="FCF986EA15E6E293A5644F10B4322F04D67658D8"

# 跨平台计算文件 SHA-256（macOS 使用 shasum，Linux 使用 sha256sum）。
ffmpeg_sha256_file() {
  local file_path="$1"
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "${file_path}" | awk '{print $1}'
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "${file_path}" | awk '{print $1}'
  else
    echo "错误：缺少 shasum 或 sha256sum，无法校验源码包完整性。" >&2
    return 1
  fi
}

# 下载、校验并解压 FFmpeg 上游源码到指定临时工作目录。
# 调用后设置调用方可用的 SRC_DIR="${work_dir}/ffmpeg-${FFMPEG_VERSION}"。
ffmpeg_download_and_verify_source() {
  local work_dir="$1"
  local tarball_path="${work_dir}/${FFMPEG_TARBALL}"
  local asc_path="${work_dir}/${FFMPEG_TARBALL}.asc"
  local key_path="${work_dir}/ffmpeg-devel.asc"
  local src_dir="${work_dir}/ffmpeg-${FFMPEG_VERSION}"

  echo "==> [1/6] 下载 FFmpeg ${FFMPEG_VERSION} 源码包：${FFMPEG_URL}"
  curl -fL --retry 3 --retry-delay 2 -o "${tarball_path}" "${FFMPEG_URL}"

  echo "==> [2/6] 校验源码包 SHA-256"
  local actual_sha256
  actual_sha256="$(ffmpeg_sha256_file "${tarball_path}")"
  if [[ "${actual_sha256}" != "${FFMPEG_SHA256}" ]]; then
    echo "错误：源码包 SHA-256 校验失败！" >&2
    echo "  期望：${FFMPEG_SHA256}" >&2
    echo "  实际：${actual_sha256}" >&2
    return 1
  fi
  echo "SHA-256 匹配：${actual_sha256}"

  if command -v gpg >/dev/null 2>&1; then
    echo "==> [2.5/6] 检测到 gpg，执行上游 .asc 签名校验（无状态临时 keyring，不依赖 gpg-agent）"
    curl -fL --retry 3 --retry-delay 2 -o "${asc_path}" "${FFMPEG_ASC_URL}"
    curl -fL --retry 3 --retry-delay 2 -o "${key_path}" "${FFMPEG_GPG_KEY_URL}"
    local actual_key_sha256
    actual_key_sha256="$(ffmpeg_sha256_file "${key_path}")"
    if [[ "${actual_key_sha256}" != "${FFMPEG_GPG_KEY_SHA256}" ]]; then
      echo "错误：FFmpeg 官方 PGP 公钥 SHA-256 不匹配！" >&2
      return 1
    fi
    local gpg_empty_home="${work_dir}/gpg-empty"
    mkdir -p "${gpg_empty_home}"
    chmod 700 "${gpg_empty_home}"
    local imported_fpr
    imported_fpr="$(gpg --batch --no-options --homedir "${gpg_empty_home}" --show-keys --with-colons "${key_path}" | awk -F: '$1 == "fpr" { print $10; exit }')"
    if [[ "${imported_fpr}" != "${FFMPEG_GPG_FINGERPRINT}" ]]; then
      echo "错误：GPG 公钥指纹不匹配（实际：${imported_fpr}，期望：${FFMPEG_GPG_FINGERPRINT}）。" >&2
      return 1
    fi
    local keyring_path="${work_dir}/ffmpeg-devel.gpg"
    gpg --batch --yes --no-options --homedir "${gpg_empty_home}" --dearmor --output "${keyring_path}" "${key_path}"
    if command -v gpgv >/dev/null 2>&1; then
      gpgv --keyring "${keyring_path}" "${asc_path}" "${tarball_path}"
    else
      local gpg_home
      gpg_home="$(mktemp -d /tmp/lt-gpg.XXXXXX)"
      chmod 700 "${gpg_home}"
      GNUPGHOME="${gpg_home}" gpg --batch --no-default-keyring --keyring "${keyring_path}" --verify "${asc_path}" "${tarball_path}"
      rm -rf "${gpg_home}"
    fi
  else
    echo "提示：本机未安装 gpg，跳过 .asc 签名校验（已完成 SHA-256 强校验）。"
  fi

  echo "==> [3/6] 解压源码"
  tar -xf "${tarball_path}" -C "${work_dir}"

  if [[ ! -f "${src_dir}/COPYING.LGPLv2.1" ]]; then
    echo "错误：源码包中未找到 COPYING.LGPLv2.1。" >&2
    return 1
  fi
}
