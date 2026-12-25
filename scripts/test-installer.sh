#!/usr/bin/env bash
# Test the curl installer against a local directory of release assets (for
# example assets downloaded from a draft GitHub Release). Serves the folder on
# 127.0.0.1, installs through the documented `curl ... | bash` path, then runs
# the installed binary's --version and the full release smoke test.
set -euo pipefail

ASSETS=""
VERSION=""

usage() {
  echo "Usage: bash scripts/test-installer.sh --assets <dir> --version <vX.Y.Z>" >&2
}

while [ $# -gt 0 ]; do
  case "$1" in
    --assets)
      [ $# -ge 2 ] || { usage; exit 2; }
      ASSETS="$2"
      shift 2
      ;;
    --assets=*)
      ASSETS="${1#--assets=}"
      shift
      ;;
    --version)
      [ $# -ge 2 ] || { usage; exit 2; }
      VERSION="$2"
      shift 2
      ;;
    --version=*)
      VERSION="${1#--version=}"
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "test-installer: unknown argument: $1" >&2
      usage
      exit 2
      ;;
  esac
done

if [ -z "$ASSETS" ] || [ ! -d "$ASSETS" ]; then
  echo "test-installer: --assets must point to a directory of release assets" >&2
  exit 2
fi
if [ -z "$VERSION" ]; then
  echo "test-installer: --version is required (vX.Y.Z)" >&2
  exit 2
fi

ASSETS="$(cd "$ASSETS" && pwd)"
if [ ! -f "$ASSETS/install.sh" ] || [ ! -f "$ASSETS/SHA256SUMS" ]; then
  echo "test-installer: $ASSETS must contain install.sh and SHA256SUMS" >&2
  exit 2
fi
command -v curl >/dev/null 2>&1 || { echo "test-installer: curl is required" >&2; exit 1; }
command -v python3 >/dev/null 2>&1 || { echo "test-installer: python3 is required" >&2; exit 1; }
command -v bun >/dev/null 2>&1 || { echo "test-installer: bun is required" >&2; exit 1; }

PORT="$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/atrium-installer-test.XXXXXX")"
SERVER_PID=""
cleanup() {
  if [ -n "$SERVER_PID" ]; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT

python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$ASSETS" >"$TMP/http.log" 2>&1 &
SERVER_PID=$!

READY=0
for _ in $(seq 1 100); do
  if curl -fsS -o /dev/null "http://127.0.0.1:${PORT}/SHA256SUMS" 2>/dev/null; then
    READY=1
    break
  fi
  sleep 0.1
done
if [ "$READY" != "1" ]; then
  echo "test-installer: local asset server did not start" >&2
  cat "$TMP/http.log" >&2 || true
  exit 1
fi

BASE="http://127.0.0.1:${PORT}"
EXPECTED="${VERSION#v}"
INSTALL_DIR="$TMP/bin"
mkdir -p "$TMP/home"

echo "Installing ${VERSION} from ${BASE} into ${INSTALL_DIR} via curl | bash"
curl -fsSL "${BASE}/install.sh" | HOME="$TMP/home" bash -s -- --version "$VERSION" --base-url "$BASE" --dir "$INSTALL_DIR"

[ -x "${INSTALL_DIR}/atrium" ] || { echo "test-installer: atrium binary missing after install" >&2; exit 1; }
[ -f "${INSTALL_DIR}/web/index.html" ] || { echo "test-installer: web assets missing after install" >&2; exit 1; }
GOT="$("${INSTALL_DIR}/atrium" --version)"
if [ "$GOT" != "$EXPECTED" ]; then
  echo "test-installer: atrium --version printed '${GOT}', expected '${EXPECTED}'" >&2
  exit 1
fi
echo "Installed binary reports version ${GOT}; running release smoke test"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
(cd "$REPO_ROOT" && bun run scripts/smoke-release.ts --binary "${INSTALL_DIR}/atrium" --version "$VERSION")
