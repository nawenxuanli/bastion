#!/bin/sh
# Builds native/BastionAuth.app: the system's Touch ID / login password prompt for saved passwords and cards. It's an
# app bundle named Bastion, with Bastion's icon, so the prompt names Bastion. Packaging copies it into Bastion.app.
set -e
cd "$(dirname "$0")"
APP=BastionAuth.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
swiftc -O -o "$APP/Contents/MacOS/Bastion" auth.swift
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
