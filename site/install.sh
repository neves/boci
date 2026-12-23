#!/usr/bin/env sh
set -eu

REPO="neves/boci"
RELEASES_URL="https://github.com/${REPO}/releases/latest"
INSTALL_DIR="${BOCI_INSTALL_DIR:-$HOME/.local/bin}"

print_alternatives() {
  cat >&2 <<EOF
Alternative installation methods:
  - npm:      npm install -g boci-cli
  - Homebrew: brew install neves/tap/boci
  - mise:     mise use -g github:${REPO}
  - Releases: ${RELEASES_URL}
EOF
}

fail() {
  echo "Error: $1" >&2
  if [ -n "${2:-}" ]; then
    echo "Recovery: $2" >&2
  fi
  echo "" >&2
  print_alternatives
  exit 1
}

path_contains() {
  needle="$1"
  while [ "$needle" != "/" ] && [ "${needle%/}" != "$needle" ]; do
    needle="${needle%/}"
  done
  old_ifs="$IFS"
  IFS=":"
  set -f
  for entry in ${PATH:-}; do
    while [ "$entry" != "/" ] && [ "${entry%/}" != "$entry" ]; do
      entry="${entry%/}"
    done
    if [ "$entry" = "$needle" ]; then
      set +f
      IFS="$old_ifs"
      return 0
    fi
  done
  set +f
  IFS="$old_ifs"
  return 1
}

print_path_guidance() {
  dir="$1"
  shell_path="${SHELL:-sh}"
  shell_name="${shell_path##*/}"

  echo ""
  echo "Note: ${dir} is not in your PATH."

  case "$shell_name" in
    zsh)
      echo "To use boci in this session, run:"
      printf '  export PATH="%s:$PATH"\n' "$dir"
      echo "To add it permanently to ~/.zshrc, run:"
      printf "  echo 'export PATH=\"%s:\$PATH\"' >> ~/.zshrc\n" "$dir"
      ;;
    bash)
      if [ "$OS" = "darwin" ]; then
        profile_file="~/.bash_profile"
      else
        profile_file="~/.bashrc"
      fi
      echo "To use boci in this session, run:"
      printf '  export PATH="%s:$PATH"\n' "$dir"
      echo "To add it permanently to ${profile_file}, run:"
      printf "  echo 'export PATH=\"%s:\$PATH\"' >> %s\n" "$dir" "$profile_file"
      ;;
    fish)
      echo "To use boci in this session, run:"
      printf '  set -gx PATH "%s" $PATH\n' "$dir"
      echo "To add it permanently to ~/.config/fish/config.fish, run:"
      printf "  echo 'set -gx PATH \"%s\" \$PATH' >> ~/.config/fish/config.fish\n" "$dir"
      ;;
    *)
      echo "To use boci in this session, run:"
      printf '  export PATH="%s:$PATH"\n' "$dir"
      echo "To add it permanently to ~/.profile, run:"
      printf "  echo 'export PATH=\"%s:\$PATH\"' >> ~/.profile\n" "$dir"
      ;;
  esac

  echo "Then run 'boci --version' to verify your installation."
}

OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
ARCH="$(uname -m)"

case "$OS" in
  linux) OS="linux" ;;
  darwin) OS="darwin" ;;
  *)
    fail "Unsupported OS: ${OS}. Supported operating systems for install.sh are Linux and macOS (for Windows, use install.ps1)." \
      "Use a supported platform or install boci using one of the alternative methods below."
    ;;
esac

case "$ARCH" in
  x86_64|amd64) ARCH="x64" ;;
  arm64|aarch64) ARCH="arm64" ;;
  *)
    fail "Unsupported architecture: ${ARCH}. Supported targets are Linux x64/arm64 (glibc/musl), macOS x64/arm64, and Windows x64." \
      "Download a compatible build or install boci using one of the alternative methods below."
    ;;
esac

if ! command -v curl >/dev/null 2>&1; then
  fail "Required command 'curl' was not found in PATH." \
    "Install curl using your system package manager and re-run this installer, or use an alternative method below."
fi

ASSET="boci-${OS}-${ARCH}"
if [ "$OS" = "linux" ] && { [ -f /etc/alpine-release ] || { command -v ldd >/dev/null 2>&1 && ldd --version 2>&1 | grep -qi musl; }; }; then
  ASSET="${ASSET}-musl"
fi
BASE_URL="${BOCI_RELEASE_BASE_URL:-https://github.com/${REPO}/releases/latest/download}"
URL="${BASE_URL}/${ASSET}"
SUMS_URL="${BASE_URL}/SHA256SUMS"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

if ! curl -fsSL --retry 3 --retry-delay 2 "$URL" -o "${TMP_DIR}/${ASSET}"; then
  fail "Failed to download ${ASSET} from ${URL}." \
    "Check your network connection, proxy settings, or release URL and try again."
fi

if ! curl -fsSL --retry 3 --retry-delay 2 "$SUMS_URL" -o "${TMP_DIR}/SHA256SUMS"; then
  fail "Failed to download SHA256SUMS from ${SUMS_URL}." \
    "Check your network connection, proxy settings, or release URL and try again."
fi

EXPECTED="$(awk -v asset="$ASSET" '{ f = $2; sub(/^\*/, "", f); if (f == asset) { print $1; exit } }' "${TMP_DIR}/SHA256SUMS")"
if [ -z "$EXPECTED" ]; then
  fail "Checksum for ${ASSET} was not found in SHA256SUMS." \
    "Verify that the release finished publishing or download the binary directly from GitHub Releases."
fi

if command -v sha256sum >/dev/null 2>&1; then
  ACTUAL="$(sha256sum "${TMP_DIR}/${ASSET}" | awk '{ print $1 }')"
elif command -v shasum >/dev/null 2>&1; then
  ACTUAL="$(shasum -a 256 "${TMP_DIR}/${ASSET}" | awk '{ print $1 }')"
else
  fail "Neither 'sha256sum' nor 'shasum' was found to verify the downloaded binary." \
    "Install coreutils (sha256sum) or perl (shasum) and re-run this installer, or use an alternative method below."
fi

if [ "$ACTUAL" != "$EXPECTED" ]; then
  fail "Checksum verification failed for ${ASSET}: expected ${EXPECTED}, got ${ACTUAL}." \
    "The download may be corrupted or incomplete. Re-run the installer or download directly from GitHub Releases."
fi

mkdir -p "$INSTALL_DIR"
mv "${TMP_DIR}/${ASSET}" "${INSTALL_DIR}/boci"
chmod +x "${INSTALL_DIR}/boci"

echo "Installed boci to ${INSTALL_DIR}/boci"
if path_contains "$INSTALL_DIR"; then
  echo "Run 'boci --version' to verify your installation."
else
  print_path_guidance "$INSTALL_DIR"
fi
