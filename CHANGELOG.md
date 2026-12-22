# Bastion release notes

## 0.9.1 (beta)

**Fixed**

- Settings… (⌘,) opens Settings again instead of a blank window.
- Typing an IP address (like `192.168.1.1`, a router's page) opens it instead of searching for it.
- Closing a window that used Reading Mode frees its memory.
- ⌘Z only undoes what the bar at the bottom of the window shows.

## 0.9.0 (beta)

The first beta on the way to 1.0. If you're coming from 0.1.0, download this version from the release page once;
from here on, Bastion › Check for Updates can install new versions itself.

**New**

- **Welcome window** the first time you open Bastion: make it your default browser, import from another browser,
  and pick how Guard and YouTube work. Help › Welcome to Bastion shows it again.
- **Settings** (⌘,): default browser, update checks, vertical tabs, bookmarks bar, YouTube videos and Guard's
  defaults for all sites, in one window.
- **Import** (File menu): bookmarks and history from Chrome, Brave, Edge, Arc, Vivaldi or Firefox, or a bookmarks
  file from Safari; passwords from the CSV file browsers export.
- **Install and Restart**: Bastion downloads a new version, checks its signature, and replaces itself.
- **One app for Apple Silicon and Intel Macs.**
- **Find in Page** (⌘F) and **Print** (⌘P).
- **Error pages** that say what went wrong in plain words, and a Reload button for a tab that crashed.
- **Download Addresses** panel (⇧⌘L): paste download addresses, copy an address, resume a download from its address.
- **Referrer privacy** in Guard: other sites see only which site you came from, not the page.
- **Help › Release Notes**: this page.

**Fixed**

- Sign-in popups (Google, Apple and others) open as real windows and finish signing you in.
- Sites must ask before using your camera, microphone, location and other sensitive permissions.
- Bastion's data files are saved safely: a crash mid-save can't lose them, and a damaged file is kept aside.
- Saved logins match on the same site (`accounts.example.com` and `example.com`).
- Generated passwords fit the field's length limit.
- A copied password is cleared from the clipboard after a minute.

**Under the hood**

- Electron 45.8.2 (Chromium security fixes).
- The code is split into modules by job, with an end-to-end test of the real app and checks on every change.

## 0.1.0

The first public version.
