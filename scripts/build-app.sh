#!/bin/bash
# Builds and signs Duo.app. Usage: scripts/build-app.sh [output folder]
# With DUO_RELEASE=1 the signature carries Apple's time stamp, which a download needs (see release.sh).
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="${1:-dist.noindex}"; mkdir -p "$OUT"; APP="$OUT/Duo.app"; ID=com.silasclough.duo; V=$(node -p "require('./package.json').version")
[ ! -e "$APP" ] || { echo "$APP already exists. Move it first."; exit 1; }
ditto node_modules/electron/dist/Electron.app "$APP"
C="$APP/Contents"; P=/usr/libexec/PlistBuddy
mv "$C/MacOS/Electron" "$C/MacOS/Duo"
set_key() { $P -c "Set :$2 $3" "$1" 2>/dev/null || $P -c "Add :$2 string $3" "$1"; }
I="$C/Info.plist"
for kv in "CFBundleExecutable Duo" "CFBundleName Duo" "CFBundleDisplayName Duo" "CFBundleIdentifier $ID" "CFBundleShortVersionString $V" "CFBundleVersion $V" "CFBundleIconFile icon.icns"; do set_key "$I" ${kv%% *} "${kv#* }"; done
$P -c "Delete :ElectronAsarIntegrity" "$I" 2>/dev/null || true
for h in "$C/Frameworks/"Electron\ Helper*.app; do
  old=$(basename "$h" .app); new="${old/Electron/Duo}"; mv "$h/Contents/MacOS/$old" "$h/Contents/MacOS/$new"
  s=$(echo "${new#Duo Helper}" | tr -d ' ()' | tr A-Z a-z)
  set_key "$h/Contents/Info.plist" CFBundleExecutable "$new"; set_key "$h/Contents/Info.plist" CFBundleName "$new"; set_key "$h/Contents/Info.plist" CFBundleDisplayName "$new"; set_key "$h/Contents/Info.plist" CFBundleIdentifier "$ID.helper${s:+.$s}"
  mv "$h" "$C/Frameworks/$new.app"
done
cp scripts/icon.icns "$C/Resources/icon.icns"; rm -f "$C/Resources/default_app.asar" "$C/Resources/electron.icns"
R="$C/Resources/app"; mkdir -p "$R/node_modules/marked/lib" "$R/node_modules/dompurify/dist"
cp -R src package.json "$R/"; cp node_modules/marked/lib/marked.umd.js "$R/node_modules/marked/lib/"; cp node_modules/marked/LICENSE* "$R/node_modules/marked/"; cp node_modules/dompurify/dist/purify.min.js "$R/node_modules/dompurify/dist/"; cp node_modules/dompurify/LICENSE "$R/node_modules/dompurify/"
mkdir -p native/build; xcrun swiftc -O -parse-as-library -swift-version 5 -target arm64-apple-macos26.0 native/dictate.swift native/voice.swift -o native/build/dictate
xcrun clang -O2 -fobjc-arc -arch arm64 -mmacosx-version-min=26.0 -framework AppKit -framework CoreImage -framework IOSurface -framework ImageIO native/simulator.m -o native/build/simulator; cp native/build/simulator "$C/MacOS/simulator"
mkdir "$C/Resources/licenses"; cp LICENSE "$C/Resources/licenses/Duo.txt"; cp node_modules/electron/dist/LICENSE "$C/Resources/licenses/Electron.txt"; cp node_modules/electron/dist/LICENSES.chromium.html "$C/Resources/licenses/Chromium.html"
cp native/build/dictate "$C/MacOS/dictate"; cp native/whisper.py native/parakeet.py native/speak.py "$R/src/core/"
set_key "$I" NSMicrophoneUsageDescription mic
$P -c "Set :NSMicrophoneUsageDescription Duo uses the microphone only while you dictate. Speech is turned into text on this Mac." "$I"
find "$APP" -name '._*' -delete; xattr -cr "$APP"
SIGN=${DUO_SIGN:-$(security find-identity -v -p codesigning | awk '/Developer ID Application/{print $2; exit}')}; SIGN=${SIGN:--}; STAMP=--timestamp=none; [ -z "${DUO_RELEASE:-}" ] || STAMP=--timestamp
sign() { codesign --force $STAMP --options runtime --entitlements scripts/entitlements.plist -s "$SIGN" "$1"; }
F="$C/Frameworks"; find "$F/Electron Framework.framework/Versions/A" -type f \( -name '*.dylib' -o -name chrome_crashpad_handler \) -print0 | while IFS= read -r -d '' f; do sign "$f"; done
for f in "$F"/*.framework; do find "$f" -name ShipIt -type f -print0 | while IFS= read -r -d '' x; do sign "$x"; done; sign "$f"; done
for f in "$F"/*.app; do sign "$f"; done
sign "$C/MacOS/dictate"; codesign --force $STAMP --options runtime --entitlements scripts/simulator.plist -s "$SIGN" "$C/MacOS/simulator"; sign "$APP"; codesign --verify --deep --strict "$APP"; echo "Built $APP"
