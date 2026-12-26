#!/bin/bash
# Makes Duo.dmg, approved by Apple so it opens without a warning. Usage: scripts/release.sh <new folder>
# Needs a Developer ID certificate and a saved notarytool login (DUO_NOTARY).
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="${1:?Name a new folder}"; PROFILE="${DUO_NOTARY:-firstcut-notary}"; [ ! -e "$OUT" ] || { echo "$OUT already exists."; exit 1; }
DUO_RELEASE=1 scripts/build-app.sh "$OUT"
approve() { xcrun notarytool submit "$1" --keychain-profile "$PROFILE" --wait | tee "$OUT/notary.log"; grep -q 'status: Accepted' "$OUT/notary.log"; }
ditto -c -k --keepParent "$OUT/Duo.app" "$OUT/Duo.zip"; approve "$OUT/Duo.zip"; xcrun stapler staple "$OUT/Duo.app"; rm "$OUT/Duo.zip"
# The @2x picture keeps the window sharp on Retina screens.
sips -z 400 660 scripts/dmg.png --out "$OUT/bg.png" >/dev/null; cp scripts/dmg.png "$OUT/bg@2x.png"; tiffutil -cathidpicheck "$OUT/bg.png" "$OUT/bg@2x.png" -out "$OUT/bg.tiff"
uvx dmgbuild -s scripts/dmg.py -D out="$OUT" -D background="$OUT/bg.tiff" Duo "$OUT/Duo.dmg"
codesign --force --timestamp -s "$(security find-identity -v -p codesigning | awk '/Developer ID Application/{print $2; exit}')" "$OUT/Duo.dmg"
approve "$OUT/Duo.dmg"; xcrun stapler staple "$OUT/Duo.dmg"; spctl -a -t open --context context:primary-signature -v "$OUT/Duo.dmg"; echo "Made $OUT/Duo.dmg"
