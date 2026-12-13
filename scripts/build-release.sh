#!/usr/bin/env bash
set -euo pipefail

bun run build --outfile dist/boci-linux-x64 --target bun-linux-x64
bun run build --outfile dist/boci-linux-arm64 --target bun-linux-arm64
bun run build --outfile dist/boci-linux-x64-musl --target bun-linux-x64-musl
bun run build --outfile dist/boci-linux-arm64-musl --target bun-linux-arm64-musl
bun run build --outfile dist/boci-darwin-x64 --target bun-darwin-x64
bun run build --outfile dist/boci-darwin-arm64 --target bun-darwin-arm64
bun run build --outfile dist/boci-windows-x64.exe --target bun-windows-x64
