#!/usr/bin/env bash
# 仅升级运行时时在 Apple Silicon 执行。普通开发与 Windows 打包只校验已提交的产物。
set -euo pipefail
cd "$(dirname "$0")/.."
export RUSTUP_HOME="$HOME/.cache/linetest-rust/rustup" CARGO_HOME="$HOME/.cache/linetest-rust/cargo"
export PATH="$CARGO_HOME/bin:$PATH"
mkdir -p "$HOME/.cache/linetest-rust"
work=$(mktemp -d "$HOME/.cache/linetest-rust/build.XXXXXX")
trap 'rm -rf "$work"' EXIT
dest=$PWD/apps/desktop/resources/composition
(
  cd "$work"
  if [[ ! -x "$CARGO_HOME/bin/rustup" ]]; then
    url=https://static.rust-lang.org/rustup/dist/aarch64-apple-darwin/rustup-init
    curl -fsSL "$url" -o rustup-init
    curl -fsSL "$url.sha256" | shasum -a 256 -c -
    chmod +x rustup-init
    ./rustup-init --no-modify-path --default-toolchain 1.94.0 --profile minimal --target wasm32-unknown-unknown -y
  else
    rustup toolchain install 1.94.0 --profile minimal --target wasm32-unknown-unknown --no-self-update
  fi
  curl -fsSL https://codeload.github.com/robertknight/rten/tar.gz/refs/tags/v0.28.0 -o rten.tar.gz
  curl -fsSL https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.105/wasm-bindgen-0.2.105-aarch64-apple-darwin.tar.gz -o bindgen.tar.gz
  echo '46a3076542707a4ac4c90209c326c58a1b7336014be2329ef8f77bb3a9839aa0  rten.tar.gz' | shasum -a 256 -c -
  echo '2011b2027c3dc68616c3d3265be95f37e12fef8ef21e2dcf0011275da58d19bb  bindgen.tar.gz' | shasum -a 256 -c -
  tar xzf rten.tar.gz
  tar xzf bindgen.tar.gz
  curl -fsSL https://raw.githubusercontent.com/rust-lang/rust/1.94.0/LICENSE-MIT -o rust-license
  curl -fsSL https://huggingface.co/opencv/face_detection_yunet/raw/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/LICENSE -o face-license
  curl -fsSL https://huggingface.co/opencv/object_detection_nanodet/raw/5bfd47077350a726ad440dd7bd1e1e35e8ebcfb2/LICENSE -o subject-license
  cd rten-0.28.0
  args=(-p rten --locked --target wasm32-unknown-unknown --no-default-features --features onnx_format,wasm_api)
  cargo +1.94.0 tree "${args[@]}" -e normal,build --prefix none --format '{p}|{l}' > ../licenses-list
  export RUSTFLAGS="-C target-feature=+simd128 --remap-path-prefix=$PWD=/rten --remap-path-prefix=$CARGO_HOME=/cargo"
  cargo +1.94.0 build "${args[@]}" --release
  ../wasm-bindgen-*/wasm-bindgen target/wasm32-unknown-unknown/release/rten.wasm --out-dir ../dist --target web --omit-default-module-path
)
cp "$work/dist/rten_bg.wasm" "$dest/"
(echo '/* global TextEncoder, TextDecoder, WebAssembly, Response, console, Request, URL, fetch */'; cat "$work/dist/rten.js") > "$dest/rten.js"
sed '/^\/\* .*lint:disable \*\//d; /^\/\* eslint-disable \*\//d' "$work/dist/rten.d.ts" > "$dest/rten.d.ts"
pnpm exec prettier --write "$dest"/rten.{js,d.ts}
node scripts/verify-composition.mjs "$work"
