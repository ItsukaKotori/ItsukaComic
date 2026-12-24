#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
PRODUCT="ItsukaComic"
ASSET="ItsukaComic-mac-arm64.dmg"
ENTITLEMENTS="$ROOT/src-tauri/entitlements.plist"
OUTPUT_DIR=${OUTPUT_DIR:-"$ROOT/dist"}
BUILD_TARGET=${BUILD_TARGET:-}
if [[ -n "$BUILD_TARGET" ]]; then
  BUNDLE_DIR=${BUNDLE_DIR:-"$ROOT/src-tauri/target/$BUILD_TARGET/release/bundle/macos"}
else
  BUNDLE_DIR=${BUNDLE_DIR:-"$ROOT/src-tauri/target/release/bundle/macos"}
fi
SKIP_BUILD=${SKIP_BUILD:-0}
SKIP_SIGN=${SKIP_SIGN:-0}
SKIP_NOTARIZE=${SKIP_NOTARIZE:-0}
SIGN_IDENTITY=${SIGN_IDENTITY:-}
APPLE_ID=${APPLE_ID:-}
APPLE_PASSWORD=${APPLE_PASSWORD:-}
APPLE_TEAM_ID=${APPLE_TEAM_ID:-}

if [[ "$SKIP_BUILD" != "1" ]]; then
  (
    cd "$ROOT"
    BUILD_ARGS=(--bundles app)
    if [[ -n "$BUILD_TARGET" ]]; then
      BUILD_ARGS=(--target "$BUILD_TARGET" --bundles app)
    fi
    env -u APPLE_SIGNING_IDENTITY -u APPLE_CERTIFICATE -u APPLE_CERTIFICATE_PASSWORD \
      -u APPLE_ID -u APPLE_PASSWORD -u APPLE_TEAM_ID \
      npm run tauri:build -- "${BUILD_ARGS[@]}"
  )
fi

APP_PATH=${APP_PATH:-}
if [[ -z "$APP_PATH" ]]; then
  APP_PATH=$(find "$BUNDLE_DIR" -maxdepth 1 -name "$PRODUCT.app" -print -quit 2>/dev/null || true)
fi
if [[ -z "$APP_PATH" || ! -d "$APP_PATH" ]]; then
  echo "missing app bundle: ${APP_PATH:-$BUNDLE_DIR/$PRODUCT.app}" >&2
  exit 1
fi
APP_PATH=$(cd "$APP_PATH/.." && pwd)/$(basename "$APP_PATH")

ADHOC=0
if [[ -z "$SIGN_IDENTITY" ]]; then
  ADHOC=1
  SIGN_IDENTITY="-"
fi
if [[ "$ADHOC" == "0" && "$SKIP_NOTARIZE" != "1" ]]; then
  if [[ -z "$APPLE_ID" || -z "$APPLE_PASSWORD" || -z "$APPLE_TEAM_ID" ]]; then
    echo "Developer ID signing requires APPLE_ID, APPLE_PASSWORD and APPLE_TEAM_ID" >&2
    exit 1
  fi
fi

sign_item() {
  local item=$1
  if [[ "$ADHOC" == "1" ]]; then
    codesign --force --sign - --timestamp=none "$item"
  else
    codesign --force --options runtime --timestamp --sign "$SIGN_IDENTITY" "$item"
  fi
}

sign_app() {
  if [[ "$SKIP_SIGN" == "1" ]]; then
    return
  fi
  local dylib="$APP_PATH/Contents/Resources/resources/libpdfium.dylib"
  if [[ ! -f "$dylib" ]]; then
    echo "missing bundled pdfium dylib: $dylib" >&2
    exit 1
  fi
  sign_item "$dylib"
  if [[ "$ADHOC" == "1" ]]; then
    codesign --force --deep --sign - --timestamp=none --entitlements "$ENTITLEMENTS" "$APP_PATH"
  else
    codesign --force --options runtime --timestamp --entitlements "$ENTITLEMENTS" \
      --sign "$SIGN_IDENTITY" "$APP_PATH"
  fi
  codesign --verify --deep --strict --verbose=2 "$APP_PATH"
}

notarize() {
  local target=$1
  if ! xcrun notarytool submit "$target" \
    --apple-id "$APPLE_ID" \
    --password "$APPLE_PASSWORD" \
    --team-id "$APPLE_TEAM_ID" \
    --wait \
    --output-format json > "$TMP_DIR/notarize.json"; then
    cat "$TMP_DIR/notarize.json" >&2 || true
    exit 1
  fi
  cat "$TMP_DIR/notarize.json"
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert d.get("status") == "Accepted", d' \
    "$TMP_DIR/notarize.json"
}

TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/itsuka-release.XXXXXX")
STAGE_DIR="$TMP_DIR/stage"
trap 'rm -rf "$TMP_DIR"' EXIT

sign_app

if [[ "$ADHOC" == "0" && "$SKIP_NOTARIZE" != "1" ]]; then
  ditto -c -k --sequesterRsrc --keepParent "$APP_PATH" "$TMP_DIR/app.zip"
  notarize "$TMP_DIR/app.zip"
  xcrun stapler staple "$APP_PATH"
  xcrun stapler validate "$APP_PATH"
fi

mkdir -p "$OUTPUT_DIR" "$STAGE_DIR"
ditto "$APP_PATH" "$STAGE_DIR/$(basename "$APP_PATH")"
ln -s /Applications "$STAGE_DIR/Applications"
DMG="$OUTPUT_DIR/$ASSET"
rm -f "$DMG" "$DMG.sha256"
hdiutil create -volname "$PRODUCT" -srcfolder "$STAGE_DIR" -ov -format UDZO "$DMG"

if [[ "$ADHOC" == "0" && "$SKIP_NOTARIZE" != "1" ]]; then
  codesign --force --timestamp --sign "$SIGN_IDENTITY" "$DMG"
  notarize "$DMG"
  xcrun stapler staple "$DMG"
  xcrun stapler validate "$DMG"
fi

hdiutil verify "$DMG" >/dev/null
(cd "$OUTPUT_DIR" && shasum -a 256 "$ASSET" > "$ASSET.sha256")
echo "release assets ready in $OUTPUT_DIR"
