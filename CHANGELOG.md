# Bastion release notes

## 0.9.7 (beta)

**New**

- No internet? The offline page has a game: Rampart Run. Space or a click jumps, ↓ ducks. Your best score is kept.

**Fixed**

- With two profiles open, coming back to Bastion from another app shows both, with the one you used last in front. Before, only the profile opened first came back.
- Picking a profile that's already open shows its window instead of opening another one.

**Under the hood**

- Electron 45.8.3 (Chromium security fixes).

## 0.9.6 (beta)

**New**

- Closing a window or quitting asks first if a tab has unsaved changes: once for all of them, and Cancel keeps every tab. So does installing an update. Shutting down or logging out of the Mac doesn't ask.

## 0.9.5 (beta)

**New**

- Closing a tab with unsaved changes asks first, also with Close Other Tabs and the like. Closing a whole window or quitting doesn't ask yet.
- A tab with unsaved changes stays loaded in the background, instead of losing them after 30 minutes. Unload Tab asks first.

## 0.9.4 (beta)

**Fixed**

- Sign-in popups get all of Guard: fingerprinting protection, cookie and referrer trimming, and social embed blocking. Turning Guard off for a site counts in its popups too.
- Sites can ask for the camera, microphone or location in a popup, instead of being refused without a question.
- A popup for a site without HTTPS loads over HTTP, like a tab does, and one that can't load says why.
- "Forget me when I close this site" also works when you close the whole window, or the last tab.
- Closing the last normal window while a private window or Settings is open no longer loses its tabs once you open another window: it's in Reopen Closed Window.
- The History panel's search finds all 5,000 visits Bastion keeps, not only the latest 1,000, and ↓ no longer gets stuck on imported visits with the same time.
- Find in Page searches the article you see in Reading Mode, not the page behind it.
- The questions about your camera, microphone and location read properly ("Allow example.com to use your location?").
- New Tor Identity stops and forgets Tor downloads.
- Clearing history forgets site icons even when only closed tabs or windows were left to clear.
- A popup with unsaved changes no longer stops Bastion halfway through quitting.
- The menu bar shows the right YouTube and update-check setting after you change it from a toolbar menu.

## 0.9.3 (beta)

**New**

- Right-click a web page for a menu: open, copy or download links and images, copy or search for selected text, paste, spelling suggestions, Back, Forward and Reload.
- Sites that ask for a username and password through the browser (routers, printers) show a sign-in panel.
- Sites can share your screen, after you allow it.

**Fixed**

- A tab that closes itself no longer leaves a dead tab behind that stopped the session being saved.
- Pages keep their link to a tab they open, so more sign-ins finish, and a form that opens a new tab sends what you typed.
- ⌘-click and middle-click open a tab in the background; ⇧-click opens a full Bastion window.
- A page with unsaved changes asks before you leave it, instead of doing nothing.
- ⌘W in Developer Tools closes them, not the tab. Reload, Back, Zoom and Print act on a sign-in popup when it's in front.
- `mailto:` and other apps' addresses open that app when you type them, and leave no blank tab when a page opens them. Allowing one kind of link no longer allows every kind, and allowing the microphone no longer allows the camera.
- Clearing history also forgets the icons of the sites in it. Deleting one entry deletes only that entry.
- Fingerprinting protection covers offscreen canvases in pages.
- Addresses like `example.com?q=1`, `пример.рф` and `view-source:…` open instead of being searched for, and typing `https://` or `www.` still shows suggestions.
- Quitting asks first while something is downloading. A tab opened only to download a file closes itself.
- Windows no longer open off the screen, and closing a tab during a fullscreen video brings the window back.
- A site can't open a made-up `data:` page in a new tab.
- Imports keep folders with blank names apart, read passwords saved without `https://`, and no longer fail on an odd character.
- Reopened tabs return to their group, and a normal tab reopened from a private window opens in a normal one.
- A full disk or an unreadable wallpaper image shows a message instead of an error.

## 0.9.2 (beta)

**Fixed**

- Files you download get macOS's "downloaded from the internet" mark, so macOS checks a downloaded app before it first opens.
- ⌘W in Settings or a sign-in popup closes that window, not a tab behind it.
- A bookmarks bar folder with many bookmarks scrolls instead of running off the bottom of the window.
- Typing an email address in the address bar searches for it.
- An IPv6 address like `[::1]:3000` opens instead of being searched for.
- A username typed on one site is no longer offered with a password saved on another.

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
