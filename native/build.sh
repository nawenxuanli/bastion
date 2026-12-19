#!/bin/sh
# Builds native/BastionAuth.app: the system's Touch ID / login password prompt for saved passwords and cards. It's an
# app bundle named Bastion, with Bastion's icon, so the prompt names Bastion. Packaging copies it into Bastion.app.
set -e
cd "$(dirname "$0")"
APP=BastionAuth.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
# Both Apple Silicon and Intel, like the universal Bastion.app it ships in. macOS 13 is also Electron's minimum.
TMP=$(mktemp -d)
swiftc -O -target arm64-apple-macos13 -o "$TMP/arm64" auth.swift
swiftc -O -target x86_64-apple-macos13 -o "$TMP/x86_64" auth.swift
lipo -create "$TMP/arm64" "$TMP/x86_64" -output "$APP/Contents/MacOS/Bastion"
rm -rf "$TMP"
cp ../build/icon.icns "$APP/Contents/Resources/icon.icns"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Bastion</string>
  <key>CFBundleDisplayName</key><string>Bastion</string>
  <key>CFBundleIdentifier</key><string>local.bastion.browser.auth</string>
  <key>CFBundleExecutable</key><string>Bastion</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSUIElement</key><true/>
</dict></plist>
PLIST
codesign --force --sign - "$APP"
