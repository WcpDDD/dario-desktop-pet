#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "此脚本需要在 Linux 上运行。" >&2
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MANIFEST="$ROOT_DIR/src-tauri/Cargo.toml"
TARGET="$(rustc -vV | sed -n 's/^host: //p')"
if [[ -z "$TARGET" ]]; then
  echo "无法识别 Rust 主机目标。" >&2
  exit 1
fi

PROFILE=release
CARGO_PROFILE_ARGS=(--release)
for arg in "$@"; do
  if [[ "$arg" == "--debug" || "$arg" == "-d" ]]; then
    PROFILE=debug
    CARGO_PROFILE_ARGS=()
  fi
done

TARGET_DIR="$(cargo metadata --locked --no-deps --format-version 1 --manifest-path "$MANIFEST" | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).target_directory')"
SIDECAR_DIR="$ROOT_DIR/src-tauri/binaries"
echo "==> 编译 dario-hook ($TARGET, $PROFILE)"
cargo build --locked --manifest-path "$MANIFEST" --target "$TARGET" "${CARGO_PROFILE_ARGS[@]}" --bin dario-hook
mkdir -p "$SIDECAR_DIR"
install -m 755 "$TARGET_DIR/$TARGET/$PROFILE/dario-hook" "$SIDECAR_DIR/dario-hook-$TARGET"

echo "==> 构建 Linux 安装包"
cd "$ROOT_DIR"
npm run tauri:build -- --target "$TARGET" --config src-tauri/tauri.linux.bundle.json "$@" -- --locked
