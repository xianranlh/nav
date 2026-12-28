#!/bin/bash
# 在 Linux 上把 .app 打成可在 macOS 打开的压缩 DMG。macOS 上仍走 electron-builder。
set -euo pipefail

if [[ $# -lt 2 || $# -gt 3 ]]; then
  echo "用法：$0 <App.app> <输出.dmg> [卷名]" >&2
  exit 2
fi

APP_PATH=$(realpath "$1")
OUT_DMG=$(realpath -m "$2")
VOLNAME=${3:-闲然导航}
TOOLS=${XIANRAN_DMG_TOOLS:-${XDG_CACHE_HOME:-${HOME}/.cache}/xianran-nav-dmg-tools}
HFS_TOOL=${HFS_TOOL:-${TOOLS}/hfsplus}
DMG_TOOL=${DMG_TOOL:-${TOOLS}/dmg}
if [[ -z "${MKFS:-}" ]]; then
  if [[ -x /usr/sbin/mkfs.hfsplus ]]; then
    MKFS=/usr/sbin/mkfs.hfsplus
  elif command -v mkfs.hfsplus >/dev/null 2>&1; then
    MKFS=$(command -v mkfs.hfsplus)
  else
    MKFS=mkfs.hfsplus
  fi
fi

for tool in "$HFS_TOOL" "$DMG_TOOL" "$MKFS"; do
  if [[ ! -x "$tool" ]]; then
    echo "缺少可执行文件：$tool" >&2
    exit 1
  fi
done
if [[ ! -d "$APP_PATH" || "${APP_PATH}" != *.app ]]; then
  echo "不是 macOS 应用包：$APP_PATH" >&2
  exit 1
fi

STAGE=$(mktemp -d)
cleanup() { rm -rf "$STAGE"; }
trap cleanup EXIT

mkdir -p "$STAGE/root"
cp -a "$APP_PATH" "$STAGE/root/"
chmod -R a+rX,u+w,go-w "$STAGE/root"

SIZE_KB=$(du -sk "$STAGE/root" | awk '{print $1}')
SIZE_MB=$(( SIZE_KB / 1024 * 3 / 2 + 96 ))
dd if=/dev/zero of="$STAGE/staged.hfs" bs=1M count="$SIZE_MB" status=none
"$MKFS" -v "$VOLNAME" "$STAGE/staged.hfs" >/dev/null
# clone_link 保留 Electron 框架里的符号链接；traverse 会把它们展开，应用无法启动。
"$HFS_TOOL" --symlinks clone_link "$STAGE/staged.hfs" addall "$STAGE/root" >/dev/null
"$HFS_TOOL" "$STAGE/staged.hfs" symlink /Applications /Applications >/dev/null

mkdir -p "$(dirname "$OUT_DMG")"
rm -f "$OUT_DMG"
"$DMG_TOOL" build "$STAGE/staged.hfs" "$OUT_DMG" >/dev/null

python3 - "$OUT_DMG" <<'PY'
import sys
data = open(sys.argv[1], "rb").read()
if data[-512:].find(b"koly") < 0:
    raise SystemExit("生成的文件没有 DMG koly 尾块")
print(f"DMG 已生成：{sys.argv[1]}（{len(data)} 字节）")
PY
