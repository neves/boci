#!/usr/bin/env bash
set -euo pipefail

target=${1:?Pass a native Bun target, for example bun-linux-x64}
outfile="dist/boci-${target#bun-}"
if [[ $target == bun-windows-* ]]; then
  outfile+=.exe
fi

bun run build --outfile "$outfile" --target "$target" --require-aot

case "$target" in
  bun-darwin-*)
    llvm-strip --strip-all "$outfile"
    codesign --force --sign - "$outfile"
    codesign --verify "$outfile"
    ;;
  bun-windows-*)
    llvm-strip --strip-all "$outfile"
    ;;
esac

test "$("./$outfile" --version)" = "$(bun -p 'require("./spec/index.json").referenceVersion')"
help=$("./$outfile" os bucket list --help)
[[ $help == *"Usage: oci os bucket list"* ]]
