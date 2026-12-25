#!/bin/sh
# Atrium curl installer for macOS and Linux.
#
# Downloads the matching release archive and SHA256SUMS, verifies SHA-256, then
# installs the atrium binary and its web/ assets into ~/.local/bin (or --dir).
set -eu

DEFAULT_REPO="yashghogre/atrium"

VERSION="${ATRIUM_VERSION:-latest}"
INSTALL_DIR="${ATRIUM_INSTALL_DIR:-}"
BASE_URL="${ATRIUM_BASE_URL:-}"
REPO="${ATRIUM_REPO:-$DEFAULT_REPO}"
API_URL="${ATRIUM_API_URL:-https://api.github.com}"

err() {
  printf 'atrium-install: %s\n' "$*" >&2
}

fail() {
  err "$*"
  exit 1
}

usage() {
  cat <<EOF
Install the Atrium CLI for macOS or Linux.

Usage:
  curl -fsSL https://github.com/${REPO}/releases/latest/download/install.sh | sh
  curl -fsSL https://github.com/${REPO}/releases/download/v0.1.0/install.sh | sh -s -- --version v0.1.0

Options:
  --version <vX.Y.Z|latest>  Release tag to install (default: latest; env ATRIUM_VERSION)
  --dir <path>               Install directory (default: \$HOME/.local/bin; env ATRIUM_INSTALL_DIR)
  --base-url <url>           Release download base URL override (env ATRIUM_BASE_URL)
  --repo <owner/repo>        GitHub repository (default: ${DEFAULT_REPO}; env ATRIUM_REPO)
  --api-url <url>            GitHub API base URL for latest (default: https://api.github.com; env ATRIUM_API_URL)
  -h, --help                 Show this help

The archive is installed as <dir>/atrium and <dir>/web/. SHA-256 is verified
before anything is written, so a bad download never touches an existing install.
On Windows use npm (npm i -g @atrium/cli) or the .zip archive from GitHub Releases.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version)
      [ $# -ge 2 ] || fail "Missing value for --version (expected vX.Y.Z or latest)."
      VERSION="$2"
      shift 2
      ;;
    --version=*)
      VERSION="${1#--version=}"
      shift
      ;;
    --dir)
      [ $# -ge 2 ] || fail "Missing value for --dir."
      INSTALL_DIR="$2"
      shift 2
      ;;
    --dir=*)
      INSTALL_DIR="${1#--dir=}"
      shift
      ;;
    --base-url)
      [ $# -ge 2 ] || fail "Missing value for --base-url."
      BASE_URL="$2"
      shift 2
      ;;
    --base-url=*)
      BASE_URL="${1#--base-url=}"
      shift
      ;;
    --repo)
      [ $# -ge 2 ] || fail "Missing value for --repo (expected owner/repo)."
      REPO="$2"
      shift 2
      ;;
    --repo=*)
      REPO="${1#--repo=}"
      shift
      ;;
    --api-url)
      [ $# -ge 2 ] || fail "Missing value for --api-url."
      API_URL="$2"
      shift 2
      ;;
    --api-url=*)
      API_URL="${1#--api-url=}"
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      fail "Unknown option or argument: $1 (run with --help for usage)."
      ;;
  esac
done

is_tag() {
  printf '%s\n' "$1" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$'
}

command -v curl >/dev/null 2>&1 || fail "curl is required to download Atrium."
command -v tar >/dev/null 2>&1 || fail "tar is required to unpack Atrium."

printf '%s' "$REPO" | grep -Eq '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' ||
  fail "Invalid repository \"$REPO\": expected owner/repo."

OS_NAME="$(uname -s)"
case "$OS_NAME" in
  Darwin) OS="darwin" ;;
  Linux) OS="linux" ;;
  *)
    fail "Unsupported operating system: $OS_NAME. Atrium's installer supports macOS and Linux; on Windows use npm (npm i -g @atrium/cli) or download the .zip archive from GitHub Releases."
    ;;
esac

ARCH_NAME="$(uname -m)"
case "$ARCH_NAME" in
  x86_64 | amd64) ARCH="x64" ;;
  arm64 | aarch64) ARCH="arm64" ;;
  *) fail "Unsupported CPU architecture: $ARCH_NAME. Supported architectures: x64 and arm64." ;;
esac

PLATFORM="${OS}-${ARCH}"
case "$PLATFORM" in
  darwin-arm64 | darwin-x64 | linux-x64 | linux-arm64) ;;
  *)
    fail "Unsupported platform: $PLATFORM. Supported platforms: darwin-arm64, darwin-x64, linux-x64, linux-arm64."
    ;;
esac

if [ "$VERSION" = "latest" ]; then
  LATEST_URL="${API_URL%/}/repos/${REPO}/releases/latest"
  LATEST_JSON="$(curl -fsSL --retry 3 --connect-timeout 15 "$LATEST_URL")" ||
    fail "Could not resolve the latest Atrium release from ${LATEST_URL}."
  TAG="$(printf '%s' "$LATEST_JSON" | tr -d '\n' | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
  [ -n "$TAG" ] || fail "Could not read the latest release tag from ${LATEST_URL}."
  is_tag "$TAG" || fail "The latest release tag \"$TAG\" is not a vX.Y.Z tag."
else
  TAG="$VERSION"
  case "$TAG" in
    v*) ;;
    *) TAG="v$TAG" ;;
  esac
  is_tag "$TAG" || fail "Invalid version \"$VERSION\": expected vX.Y.Z (for example v0.1.0) or latest."
fi

if [ -z "$INSTALL_DIR" ]; then
  [ -n "${HOME:-}" ] || fail "HOME is not set; pass --dir <path> or set ATRIUM_INSTALL_DIR."
  INSTALL_DIR="$HOME/.local/bin"
fi

if [ -z "$BASE_URL" ]; then
  BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"
fi
BASE_URL="${BASE_URL%/}"

ARCHIVE="atrium-${TAG}-${PLATFORM}.tar.gz"
TMP_ROOT="${TMPDIR:-/tmp}"
TMP_ROOT="${TMP_ROOT%/}"
WORK="$(mktemp -d "${TMP_ROOT}/atrium-install.XXXXXX")" || fail "Could not create a temporary directory."
cleanup_work() {
  rm -rf "$WORK" 2>/dev/null || true
}
trap cleanup_work 0
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

fetch() {
  curl -fsSL --retry 3 --connect-timeout 15 --max-time 300 -o "$2" "$1"
}

fetch "${BASE_URL}/${ARCHIVE}" "${WORK}/${ARCHIVE}" ||
  fail "Could not download ${ARCHIVE} from ${BASE_URL}. Check the version and your network connection."
fetch "${BASE_URL}/SHA256SUMS" "${WORK}/SHA256SUMS" ||
  fail "Could not download SHA256SUMS from ${BASE_URL}."

EXPECTED="$(awk -v file="$ARCHIVE" '$2 == file { print $1; exit }' "${WORK}/SHA256SUMS" 2>/dev/null || true)"
[ -n "$EXPECTED" ] || fail "No checksum entry for ${ARCHIVE} in SHA256SUMS; nothing was installed."

if command -v shasum >/dev/null 2>&1; then
  ACTUAL="$(shasum -a 256 "${WORK}/${ARCHIVE}" | awk '{print $1}')" || fail "Could not compute SHA-256."
elif command -v sha256sum >/dev/null 2>&1; then
  ACTUAL="$(sha256sum "${WORK}/${ARCHIVE}" | awk '{print $1}')" || fail "Could not compute SHA-256."
else
  fail "Need shasum or sha256sum to verify the download."
fi

EXPECTED="$(printf '%s' "$EXPECTED" | tr 'A-F' 'a-f')"
ACTUAL="$(printf '%s' "$ACTUAL" | tr 'A-F' 'a-f')"
if [ "$EXPECTED" != "$ACTUAL" ]; then
  fail "Checksum mismatch for ${ARCHIVE} (expected ${EXPECTED}, got ${ACTUAL}). The download may be corrupted or tampered with; nothing was installed."
fi

mkdir -p "${WORK}/extract"
tar -xzf "${WORK}/${ARCHIVE}" -C "${WORK}/extract" ||
  fail "Could not extract ${ARCHIVE}; nothing was installed."
SRC="${WORK}/extract/atrium-${TAG}-${PLATFORM}"
[ -f "${SRC}/atrium" ] || fail "The downloaded archive is missing the atrium binary; nothing was installed."
[ -f "${SRC}/web/index.html" ] || fail "The downloaded archive is missing web/index.html; nothing was installed."
chmod 755 "${SRC}/atrium" 2>/dev/null || true

mkdir -p "$INSTALL_DIR" || fail "Could not create install directory: $INSTALL_DIR"
BIN_TMP="${INSTALL_DIR}/.atrium.tmp.$$"
WEB_TMP="${INSTALL_DIR}/.atrium-web.tmp.$$"
WEB_OLD="${INSTALL_DIR}/.atrium-web.old.$$"

if ! cp "${SRC}/atrium" "$BIN_TMP"; then
  rm -f "$BIN_TMP"
  fail "Could not copy atrium into $INSTALL_DIR."
fi
if ! chmod 755 "$BIN_TMP"; then
  rm -f "$BIN_TMP"
  fail "Could not make atrium executable in $INSTALL_DIR."
fi
if ! cp -R "${SRC}/web" "$WEB_TMP"; then
  rm -rf "$BIN_TMP" "$WEB_TMP"
  fail "Could not copy web assets into $INSTALL_DIR."
fi

HAD_OLD_WEB=0
if [ -e "${INSTALL_DIR}/web" ]; then
  if ! mv "${INSTALL_DIR}/web" "$WEB_OLD"; then
    rm -rf "$BIN_TMP" "$WEB_TMP"
    fail "Could not move the existing web assets in $INSTALL_DIR."
  fi
  HAD_OLD_WEB=1
fi
if ! mv "$WEB_TMP" "${INSTALL_DIR}/web"; then
  if [ "$HAD_OLD_WEB" = "1" ]; then
    mv "$WEB_OLD" "${INSTALL_DIR}/web" 2>/dev/null || true
  fi
  rm -rf "$BIN_TMP" "$WEB_TMP"
  fail "Could not install web assets into $INSTALL_DIR."
fi
if ! mv -f "$BIN_TMP" "${INSTALL_DIR}/atrium"; then
  rm -rf "${INSTALL_DIR}/web"
  if [ "$HAD_OLD_WEB" = "1" ]; then
    mv "$WEB_OLD" "${INSTALL_DIR}/web" 2>/dev/null || true
  fi
  rm -f "$BIN_TMP"
  fail "Could not install atrium into $INSTALL_DIR."
fi
if [ "$HAD_OLD_WEB" = "1" ]; then
  rm -rf "$WEB_OLD" 2>/dev/null || true
fi

printf 'Installed Atrium %s to %s\n' "$TAG" "${INSTALL_DIR}/atrium"
case ":${PATH:-}:" in
  *":${INSTALL_DIR}:"*) ;;
  *) printf 'Add %s to your PATH to run atrium from any folder.\n' "$INSTALL_DIR" ;;
esac
printf 'Next: run "atrium init" in a project folder, then "atrium open".\n'
