#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SCRIPT="$ROOT/scripts/release-macos.sh"
TMP=$(mktemp -d "${TMPDIR%/}/itsuka-release-test.XXXXXX")
trap 'rm -rf "$TMP"' EXIT

bash -n "$SCRIPT"

APP="$TMP/fake.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/resources"
printf 'fake executable' > "$APP/Contents/MacOS/ItsukaComic"
printf 'fake dylib' > "$APP/Contents/Resources/resources/libpdfium.dylib"

OUTPUT_DIR="$TMP/dist" APP_PATH="$APP" SKIP_BUILD=1 SKIP_SIGN=1 SKIP_NOTARIZE=1 \
  "$SCRIPT"

DMG="$TMP/dist/ItsukaComic-mac-arm64.dmg"
CHECKSUM="$DMG.sha256"
[[ -f "$DMG" ]] || { echo "missing dmg" >&2; exit 1; }
[[ -f "$CHECKSUM" ]] || { echo "missing checksum" >&2; exit 1; }
grep -q '  ItsukaComic-mac-arm64.dmg$' "$CHECKSUM"
(cd "$TMP/dist" && shasum -a 256 -c ItsukaComic-mac-arm64.dmg.sha256 >/dev/null)
hdiutil verify "$DMG" >/dev/null

if OUTPUT_DIR="$TMP/dist2" APP_PATH="$TMP/missing.app" SKIP_BUILD=1 SKIP_SIGN=1 SKIP_NOTARIZE=1 \
  "$SCRIPT" >/dev/null 2>&1; then
  echo "missing app bundle should fail" >&2
  exit 1
fi

# BUILD_TARGET forwards the Rust target triple to the Tauri build.
FAKE_BIN="$TMP/bin"
mkdir -p "$FAKE_BIN"
cat > "$FAKE_BIN/npm" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$@" > "$NPM_ARGS_LOG"
EOF
chmod +x "$FAKE_BIN/npm"
NPM_ARGS_LOG="$TMP/npm-args" BUILD_TARGET=aarch64-apple-darwin PATH="$FAKE_BIN:$PATH" \
  OUTPUT_DIR="$TMP/dist3" APP_PATH="$APP" SKIP_SIGN=1 SKIP_NOTARIZE=1 \
  "$SCRIPT" >/dev/null
diff -u <(printf '%s\n' run tauri:build -- --target aarch64-apple-darwin --bundles app) "$TMP/npm-args"

# find-identity parser: only a real Developer ID Application SHA-1 is accepted.
IDENTITY_HELPER="$ROOT/scripts/find-signing-identity.sh"
printf '     1) ABCDEF0123456789ABCDEF0123456789ABCDEF01 "Developer ID Application: Test (TEAM)"\n     1 valid identities found\n' \
  | "$IDENTITY_HELPER" | grep -qx 'ABCDEF0123456789ABCDEF0123456789ABCDEF01'
EMPTY=$(printf '     0 valid identities found\n' | "$IDENTITY_HELPER")
[[ -z "$EMPTY" ]]
echo "release script test passed"
