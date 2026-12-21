#!/bin/bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
app="${1:-build}/DSH Touch Bar.app"
mkdir -p "$app/Contents/MacOS"
mkdir -p "$app/Contents/Resources"
cp native/Info.plist "$app/Contents/Info.plist"
cp LICENSE "$app/Contents/Resources/LICENSE"
xcrun clang -arch x86_64 -arch arm64 -mmacosx-version-min=11.0 -fobjc-arc -framework AppKit \
  -Wall -Wextra -Werror -Wno-unused-parameter native/main.m native/bridge.m -o "$app/Contents/MacOS/DSHTouchBar"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
printf '%s\n' "$PWD/$app"
