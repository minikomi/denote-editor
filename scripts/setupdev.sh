#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE_DIR="$ROOT_DIR/testnotes"
TMP_ROOT="$ROOT_DIR/tmp"
TARGET_DIR="$TMP_ROOT/testnotes"

if [[ ! -d "$SOURCE_DIR" ]]; then
    echo "Missing source notes directory: $SOURCE_DIR" >&2
    exit 1
fi

mkdir -p "$TMP_ROOT"
rm -rf "$TARGET_DIR"
cp -R "$SOURCE_DIR" "$TARGET_DIR"

echo "Prepared dev notes: $TARGET_DIR"
