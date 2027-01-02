# Bastion Browser

A privacy-first desktop browser (Electron/Chromium) with built-in **Guard**: blocks ads, trackers, cosmetic ad slots and YouTube ads. No wallet, rewards, AI or VPN.

Website and download: https://nawenxuanli.github.io/bastion/

## Run

```bash
npm install
npm start
```

Open a URL directly: `npx electron . https://example.com`

## Mac app

```
npm run package
```

Builds `dist/Bastion-darwin-universal/Bastion.app`, one app for Apple Silicon and Intel Macs (macOS 13 or later). Drag it into Applications.
It is ad-hoc signed only, so it runs on this Mac but other Macs will warn about it unless it is signed with an Apple Developer ID.
`npm run icon` regenerates `build/icon.icns` from `build/icon.html`.
The app and `npm start` share the same bookmarks, history and settings.

## Releasing

Bastion is free and released on GitHub: https://github.com/nawenxuanli/bastion/releases.

Once, before the first release that installs itself: `node build/release.js --new-key`. It puts the private release
key in `~/.config/bastion/release-key.pem` and the public one in `update-key.pem`; commit `update-key.pem`. Keep a copy
of the private key somewhere safe, like a password manager: without it, later releases can't install themselves, and
everyone has to download the next one by hand.

1. Set `version` in `package.json`. Tag the release with that version (`v0.2.0` for `0.2.0`): update checks compare
   the two.
2. `npm run package`, then `npm run release`. That writes `dist/Bastion-mac.zip` and `dist/Bastion-mac.zip.sig`, its
   signature.
3. Attach both files to the GitHub release, with the install note below in the release text.

Check for Updates (and the automatic check) then offers Install and Restart: Bastion downloads the zip, installs it only
if its signature matches `update-key.pem`, puts the old app in the Trash, and reopens. It falls back to the release page
in a development run, without `update-key.pem`, without the `.sig` file, or if Bastion can't write to its folder. Close
other profiles' windows first; Bastion asks.

Bastion is ad-hoc signed, not signed with a paid Apple Developer ID or notarized. So macOS blocks it the first time,
and each person has to allow it once. Updates that install themselves aren't blocked again: macOS only checks apps a
browser downloaded.

### Install note (for the release text)

1. Download `Bastion-mac.zip`, open it, and drag Bastion into Applications.
2. Open Bastion. macOS says it can't check Bastion for malicious software; click Done.
3. Open System Settings › Privacy & Security, scroll to Security, and click Open Anyway next to the Bastion message.
   Confirm with your password or Touch ID. Bastion then opens normally from now on.

Bastion isn't notarized by Apple: you're trusting this GitHub release. Download it only from the link above.

The app includes `CHANGELOG.md` (Help › Release Notes; add each version's changes there), `LICENSE`, `TERMS.md`, `PRIVACY.md` and Electron's and Chromium's licenses (Help › Terms of Use,
Privacy Notice, Licenses). See `PRIVACY.md` for every request Bastion makes, and update it if that changes.

## Features

- Tabs, back/forward/reload/home, address bar (DuckDuckGo search for non-URLs)
- Guard button with per-page blocked count; side panel with per-site on/off toggle, blocked-request list, all-time total
- Guard controls in the panel, for This site or (All sites) the defaults every other site follows; a change reloads the page, and Reset puts a site back on the defaults. Private and Tor windows' per-site changes are forgotten when those windows close
  - Trackers & ads: Block aggressively (default: every listed request, the site's own trackers too), Block cross-site (the site's own requests load) or Allow all
  - Upgrade connections to HTTPS (on): pages you open over http load over https; if https fails there, the page loads over http again for the rest of the run (and Back skips the failed try). Links lose tracking parameters (fbclid, gclid, msclkid and about 60 others)
  - Block scripts (off): no script runs, the page's own included
  - Block fingerprinting (on): canvas, WebGL, audio and CPU-count readings get small changes, the same for a site all session but different per site and per launch, which makes it harder for trackers to recognise you across sites (it doesn't stop every fingerprinting method) (`ui/shields.js`, in every frame before the page's scripts, and in web workers through the tab's debugger, which starts each one paused until it's protected)
  - Cookies: Block cross-site (default: other sites' requests and frames in the page get no cookies, except Google's sign-in, so Sign in with Google buttons keep working), Block all, or Allow all
  - Block social embeds (on): Facebook, X and LinkedIn buttons, sign-ins and embedded posts on other sites
  - Forget me when I close this site (off): once no tab in that window's session shows the site, its cookies and site storage are deleted
  - Referrer privacy (on): requests to other sites send only the origin of the page they came from (`https://site.com/`), never its full address, even when the page asks to; same-site requests keep the full referrer. Bastion Player's YouTube embed is left as it is
- Tab groups: right-click a tab › Add Tab to New Group (then type its name), Add Tab to Group or Remove from Group, or drag it: the tab follows the pointer and the others slide aside. Between two of a group's tabs, or just after its label, it joins the group; just after a group's last tab, lean it toward the group to join or away to leave (its line shows which). Drag a tab well below the strip (or right of the sidebar) to give it a window of its own. A group's tabs sit together after a coloured label (a dot until it's named), with a line in its colour; click the label to collapse or expand the group, right-click it to rename it, pick its colour, open a new tab in it, ungroup it or close all its tabs. New Tab to the Right and Duplicate Tab stay in the tab's group; pinned tabs aren't grouped. Groups come back with the session
- Profiles, like Chrome's (the round avatar at the right of the toolbar, the Profiles menu, or right-click the Dock icon): each profile keeps its own history, bookmarks, cookies, passwords and settings. Add Profile opens a new one in its own window; Edit Profile… renames it and picks its color; Delete Profile removes another, closed profile's data. Each open profile runs as its own Bastion process, so it shows its own Dock icon. Clicking Bastion in the Dock brings every open profile's windows forward, the one you used last in front; picking an open profile shows its window
- Offline page: with no internet, a page that can't load offers a game, Rampart Run (Space, ↑ or a click jumps, ↓ ducks). Its best score is kept per profile, never from private windows
- Tab search (⇧⌘A, View › Search Tabs…, or the magnifier at the end of the tab strip / top of the sidebar): a popup listing the open tabs of every window (private and Tor windows list only their own kind), then recently closed tabs. Type to filter by title or address; ↑↓ and Return or click to switch (or reopen), × closes a tab, Esc closes the popup
- Vertical tabs (View › Vertical Tabs, or right-click a tab › Use Vertical Tabs): tabs move to a sidebar on the left, with New tab at the top and pinned tabs as icons; the button at its foot collapses it to site icons. Remembered for every window
- Bookmarks: star in the address bar, bookmarks bar under the toolbar (⌘⇧B to hide/show, » opens the full list when it overflows), searchable bookmarks panel, top 8 shown as tiles on the new-tab page
- Star / ⌘D opens a small editor: rename the bookmark, pick its folder, or remove it
- Right-click any bookmark (bar, folder menu, panel, new-tab tile) for Open in New Tab, Edit… or Delete, from any page
- Deleting a bookmark, a folder (with its contents put back inside) or history entries (including Clear browsing history) shows an Undo bar at the bottom for 6 seconds; Undo (or ⌘Z) puts them back, then Redo (or ⇧⌘Z) deletes them again
- Right-click an address-bar suggestion to open it in a new tab, edit or delete its bookmark, or delete it from history (all visits)
- Bookmark folders, nested to any depth: create (inside any folder), rename (pencil), delete (contents move up a level), collapse in the panel; top-level folders show on the bookmarks bar as dropdown menus with subfolders
- Drag and drop in the panel and on the bar: reorder bookmarks, drop bookmarks into folders, drop folders into folders (a folder can't go inside itself), or onto "top level"
- Site icons in the bookmarks bar, panels and new-tab tiles, cached locally on your next visit to each site (no third-party favicon service)
- History: searchable panel grouped by day, remove single entries (✕ or right-click › Delete from History) or clear all (keeps the last 5,000 visits; the list shows the latest 1,000, and search finds them all)
- Address bar suggestions from bookmarks and history as you type (↑/↓ to pick, Enter to open)
- New-tab page with clock, private search and blocked stats
- Download Addresses (⇧⌘L, File menu or the download button's menu): a panel under the toolbar takes one or more download addresses, pasted from anywhere, such as another browser, a chat or a text file, and fills itself in when the clipboard holds some. Return downloads each http(s) address (it asks first for more than 5), Shift+Return adds a line, Esc closes it. Addresses that need another browser's sign-in won't work, since Bastion sends its own cookies. Each download's menu has Copy Download Address, and a failed download has Resume from Copied Address, which carries on in the same file from a fresh address for it
- Find in Page (⌘F, Edit › Find…): a bar at the top right shows "2 of 5" as you type; Return or ⌘G goes to the next match, Shift+Return or ⇧⌘G to the previous, Esc closes it and leaves the match selected. In reading mode it searches the article. It closes when you switch tabs or the page changes
- Welcome window on first launch (and Help › Welcome to Bastion): default browser, import, Guard and YouTube choices
- Settings (⌘, or Bastion › Settings…): default browser, update checks, vertical tabs, bookmarks bar, YouTube videos, Guard's defaults for all sites, and import, in one window. A change applies at once; sites you changed in the Guard panel keep their own settings
- File › Import Bookmarks and History… (or Settings): from Chrome, Brave, Edge, Arc, Vivaldi or Firefox, read straight from their files (they can stay open), or from a bookmarks HTML file (Safari: File › Export › Bookmarks first). Bookmarks go into an "Imported from …" folder; addresses already bookmarked or in history are skipped
- File › Import Passwords… (or Settings): from the CSV file Chrome, Safari, Firefox and others export. A login already saved for the same site and username is kept. The CSV holds passwords in plain text, so Bastion offers to move it to the Trash
- Print (⌘P, File › Print…) opens the macOS print dialog; its PDF menu saves the page as a PDF
- A page with unsaved changes (one that asks for it) asks before you leave it or close its tab. Closing a window or quitting asks once for all its tabs, and Cancel keeps them all. Shutting down or logging out of the Mac doesn't ask
- A page that can't load says why: a site that doesn't exist, no internet, a site not answering, a page Guard blocked, or a certificate that can't be trusted (Bastion never opens that one, and offers no way around it). Try Again or ⌘R retries
- A crashed page shows "This page crashed." with Reload; a tab that crashed in the background reloads when you go back to it. A page that stops responding offers Reload too
- Shortcuts: ⌘T new tab, ⌘N new window, ⌘W close, ⇧⌘T reopen closed tab, or pick one from History › Recently Closed Tabs (with its back history, in its old spot; remembered after quitting, wiped by Clear browsing history), ⌘L address bar, ⌘R reload, ⌘[ / ⌘] back/forward, Ctrl+Tab switch tabs, ⌘⇧S shields panel, ⌘D bookmark page, ⌥⌘B bookmarks, ⌘⇧B bookmarks bar, ⌘Y history, ⌥⌘I devtools
- ⌥⇧⌘T (File › Reopen All Closed Tabs) reopens every closed tab into the current window at once, each back where it was; in a private or Tor window, that window's own closed tabs
- ⌃⌥⇧⌘T (File › Clear Closed Tabs…) forgets the closed tabs ⌥⇧⌘T would reopen, after you confirm; in a private or Tor window, only that window's own
- The Bookmarks menu lists your bookmarks (folders as submenus, with site icons); ⇧⌥⌘B pops it up under the Bookmarks button
- ⌥⌘V pops up the View menu (reload, back/forward, tab switching, Guard panel, zoom) at the left of the toolbar
- ⌥⌘F pops up the File menu (new tab/window, close tab, reopen closed tab, open location) at the left of the toolbar
- ⌥⌘E pops up the Edit menu (undo/redo, cut, copy, paste, select all) at the left of the toolbar; it acts on the field or page that has focus
- ⌥⌘W pops up the Window menu (minimize, zoom, bring all to front, and every open window to switch to) at the left of the toolbar
- Help › Keyboard Shortcuts lists every shortcut (read from the menus, so it stays up to date); ⇧⌥⌘H pops up the Help menu at the left of the toolbar
- ⇧⌘N opens a private window (purple, "Private" badge): no history, closed tabs, site icons or session restore are kept, Guard changes in it are forgotten, and its cookies, cache and site data are wiped when the last private window closes
- ⌥⇧⌘N opens a private window with Tor: like a private window, but every request goes through Tor (needs `brew install tor`; Bastion starts tor for the first Tor window and stops it with the last one or on quit). The badge and new tab page show Tor's status, including when the network blocks Tor. WebRTC can't reveal your IP, but this is not Tor Browser: sites can still fingerprint Bastion
- ⇧⌘U (File > New Tor Identity, or click the Tor badge) gives Tor windows a new identity: after you confirm, all Tor windows and tabs close, Tor cookies, cache and site data are wiped, tor restarts with new circuits, and a fresh Tor window opens in the same place
- ⌥⇧⌘U (or clicking the badge) pops up the Private / Tor badge menu under the badge: in a Tor window, Tor status and New Tor Identity; in a private window, New Private Window and New Private Window with Tor
- ⌥⇧⌘W (File > Close All Private Windows, or the Private badge menu) closes every private window at once and wipes their cookies and site data; Tor windows stay open
- ⌃⇧⌘W (File > Close All Tor Windows, or the Tor badge menu) closes every Tor window at once, wipes their cookies and site data and stops tor; private windows stay open
- ⌃⌥⇧⌘W (File > Close All Private and Tor Windows) closes every private and Tor window at once, wipes their cookies and site data and stops tor; normal windows stay open
- ⌃⌥⌘W (File > Close All Normal Windows) closes every normal window, like closing them one by one: Reopen Closed Window brings them back, and the last one also returns on the next launch if you open no other; private and Tor windows stay open. With only normal windows open it quits Bastion, keeping them all for the next launch
- ⌃⌘W (File > Close All Windows) closes every window, like closing them one by one, and then Bastion quits: private and Tor windows are wiped and tor stops, the last normal window returns on the next launch, and the others are in Reopen Closed Window (⌘Q keeps them all instead)
- ⌥⌘A pops up the app menu (About, Hide, Hide Others, Show All, Quit) at the left of the toolbar
- ⌥⌘T opens the current tab's right-click menu just below that tab
- ⌃⌘B opens the first folder on the bookmarks bar; press it again for the next folder, and after the last one it closes
- In an open bookmarks bar folder: ↑/↓ move, Return opens, → opens a subfolder (or the next bar folder), ← goes back up (or to the previous bar folder), Esc closes
- The history panel opens with its search box focused: ↑/↓ move through the entries, Return opens the highlighted one (or the first), Esc closes the panel
- The bookmarks panel works the same way: ↑/↓ move, Return opens a bookmark (or collapses/expands a folder), ←/→ collapse/expand the highlighted folder, Esc closes the panel
- The Guard panel takes the keyboard too: ↑/↓ move between the Guard switch, Blocked requests and its entries, ←/→ turn Guard off/on, Return/Space work the focused control, Esc closes the panel
- Light and dark: the window follows macOS (System Settings › Appearance), switching as soon as it changes, Auto included. Websites see the same setting. The new tab page follows it too: scenes and gradients have a day version for Light and a night version for Dark; your own image keeps light text on a darkened layer
- New tab wallpaper: the Wallpaper button at the bottom right of the new tab page (or right-click the page, or View › New Tab Wallpaper) picks a scene (Rampart, Moonrise, Dusk, Fog; drawn in code, nothing is downloaded), a gradient, or Choose Image… for your own picture, which is copied into Bastion's profile. Private and Tor windows keep their plain tint
- On the new tab page, ↓ from the search box goes to the bookmark tiles; ←/→ and ↑/↓ move between tiles, Return opens one, ↑ from the top row or Esc goes back to search
- Tabs you haven't looked at for 30 minutes are unloaded to save memory (not ones playing sound or with unsaved changes) and shown dimmed; they reload with their history when clicked. Right-click a tab and choose New Tab to the Right, Reload Tab (loads an unloaded tab in the background), Unload Tab to do it right away, Duplicate Tab to copy it with its history, Move Tab to New Window, Copy Link, Bookmark Tab / Remove Bookmark, Close Other Tabs, or Close Tabs to the Right (⇧⌘T brings them back)
- Right-click a tab and choose Pin Tab to keep it as a small icon at the left of the tab strip. Pinned tabs are remembered after quitting and are skipped by Close Other Tabs and Close Tabs to the Right
- Right-click a tab and choose Mute Tab to silence it; muted tabs show a crossed-out speaker
- Open windows and their tabs (with their back/forward history and the active tab) come back after quitting or a crash (saved as you browse; background tabs load only when you click them); closing the last tab starts fresh next time
- Closing one of several windows keeps it for History › Reopen Closed Window, ⌃⇧⌘N, or pick one under Recently Closed Windows; ⌥⌘Y pops up the History menu under the History button (last 10, remembered after quitting, wiped by Clear browsing history); quitting the app (or closing the last window) keeps them all
- ⌃⌥⇧⌘N (History › Reopen All Closed Windows) reopens every closed window at once, the most recently closed in front
- ⌃⌥⌘N (History › Clear Closed Windows…) forgets every closed window, after you confirm
- ⌃⌥⌘⌫ (History › Clear Closed Tabs and Windows…) forgets every closed tab (private and Tor windows' own too) and every closed window, after you confirm
- ⇧⌘⌫ (History › Clear Browsing History…) clears browsing history, closed tabs and closed windows, after you confirm, with Undo for a few seconds (same as the History panel's Clear button)
- ⌥⇧⌘⌫ (Bookmarks › Delete All Bookmarks…) deletes every bookmark and folder, after you confirm, with Undo for a few seconds
- ⌃⌥⇧⌘⌫ (History › Clear History and Bookmarks…) clears browsing history, closed tabs and windows, and every bookmark and folder, after one prompt; one Undo brings back the history and bookmarks (closed tabs and windows stay cleared)
- ⌥⌘⌫ (History › Clear Site Data…) deletes cookies, site storage, cache and saved HTTP logins for normal windows and any open private or Tor windows, after you confirm; this signs you out of sites and can't be undone; history and bookmarks are kept
- ⌃⌘⌫ (History › Clear Cookies…) deletes only cookies, for normal windows and any open private or Tor windows, after you confirm; this signs you out of sites and can't be undone; other site data, history and bookmarks are kept
- ⌃⇧⌘⌫ (History › Clear Cache) empties the HTTP cache for normal windows and any open private or Tor windows, with no prompt (pages just load fresh); cookies, site data, history and bookmarks are kept
- ⌥⇧⌘S (History › Clear Data for This Site…) deletes the current site's cookies and site storage (local storage, IndexedDB, service workers and their caches) in this window, after you confirm, then reloads it; other sites are kept; this signs you out of that site and can't be undone (the HTTP cache can't be cleared per site: ⌃⇧⌘⌫ clears it all)
- ⌃⇧⌘S (History › Clear Cookies for This Site…) deletes only the cookies the current site uses, in this window, after you confirm, then reloads it; its other site data and other sites are kept; this signs you out of that site and can't be undone
- Downloads go straight to ~/Downloads (a number is added if the name is taken). A download button appears in the toolbar with the first download: while files download its arrow bobs and a bar under it fills, and its tooltip gives the progress. It also appears while the tab shows a PDF. Click it, or press ⌥⌘L (File › Downloads), for the list: Save PDF to Downloads when the tab shows a PDF, then each download (newest first) with Open / Show in Finder, or Pause / Resume / Cancel while it runs, plus Open Downloads Folder and Clear Finished Downloads. Private and Tor windows list only their own downloads, which stop and are forgotten when their last window closes; the list isn't kept after quitting
- While anything downloads, Bastion keeps the Mac from idle sleep. Closing a laptop's lid still puts it to sleep (macOS doesn't let apps stop that, except in clamshell mode: on power with an external display), so a download that sleep cuts off resumes by itself after waking, or from Resume in the downloads list. Quitting cancels running downloads and deletes their partial files
- Passwords & Autofill (⌥⌘P, File › Passwords & Autofill): when you sign in on a site, Bastion offers to save the login (or update it if the password changed), and remembers "Never" per site. It also notices sites that sign in from script: if the page moves on, or the password field goes away, after you typed a password. A key button in the address bar turns blue when it has something to fill: this site's logins, logins from related sites (with or without www., or a subdomain or parent domain; an https login never fills an http page), and saved addresses and cards when the page has such a form. Forms embedded in a page from another site (a sign-in widget, payment fields split across iframes) are found, saved and filled too, each tied to its own site; a card's number only goes to the frame that holds the number field. Fields inside web components (open shadow roots, as on Reddit) are found too. Address and card forms you submit are offered for saving too. On a sign-up or change-password form the key button offers Suggest Strong Password: it fills the new password and its confirmation with a random one (like `abcd-Ef3h-jk7m-NpQr`, shorter if the field allows less), generated in the page and offered for saving when you sign up. The panel is searchable and has Add Login / Add Address / Add Card; click an entry to fill it, edit it, copy or show a password, copy a card number, or delete it (with Undo). Everything is encrypted with a key kept in the macOS Keychain; card security codes are never saved, and cards only fill secure (https) pages. Showing or copying a password, and filling or copying a card, asks for Touch ID, or your Mac's login password on Macs without it, in a system prompt that names Bastion (a small helper app, BastionAuth.app, built from native/auth.swift by `npm run helper` and packaged inside Bastion.app) (then not again for a minute; copied secrets leave the clipboard after a minute). Private and Tor windows never save anything
- Bastion Player (like DuckDuckGo's Duck Player): YouTube videos, Shorts and playlists (youtube.com/watch, /shorts, /live, /playlist, youtu.be, and videos picked on YouTube itself) open in `bastion://player/<id>`, YouTube's privacy-enhanced embedded player (youtube-nocookie.com) with just the title and channel, no comments or recommendations, and live chat beside live streams. YouTube gets no cookies from it, even with Guard off or not loaded. Links with a start time keep it; videos that allow no other players, and private lists such as Watch Later and Liked videos, open on YouTube itself. A speed control on the page keeps your speed for every video. Watch on YouTube opens that video on YouTube itself; View › YouTube Videos picks Bastion Player, Ask Each Time (a choice page with Remember my choice) or Open on YouTube. Offline, archives keep their own YouTube box
- Reading mode (⇧⌘R, View › Reading Mode): on article pages a book button shows in the address bar; it opens just the article (pulled out with Mozilla Readability) in a quiet layout with the reading time, and Auto (follows macOS) / Light / Sepia / Dark themes, Serif / Sans, and text size (⌘− / ⌘=), remembered. Links open in the tab and leave reading mode; jump links stay inside the article. The article's own scripts, frames, forms and styles never run there

## How blocking works

`@ghostery/adblocker-electron` loads EasyList, EasyPrivacy, Peter Lowe's and uBlock Origin's lists (including YouTube scriptlets), the cookie-notice lists (EasyList Cookie, uBlock Origin's) and AdGuard's DNS filter (ad, tracker and device-telemetry hosts). A list that fails to download is skipped until the next refresh. Lists are cached in the app's user-data folder and refreshed once a day. YouTube changes its ad delivery often. If ads slip through, restart the app the next day to pick up fresh lists.

## Files

- `main.js`: app startup: loads the modules below and wires app events
- `boot.js`: picks this process's profile and sets its data folder (loaded first); `state.js`: shared state the modules read and replace (`S.store`, `S.history`, …); `files.js`: safe JSON saves and the settings file
- `windows.js`: creating windows, the open-window list and UI sizes; `tabs.js`: tabs, their right-click menu, the session, find in page; `groups.js`: tab groups; `pagemenu.js`: the right-click menu on pages; `signin.js`: the sign-in panel for sites that ask through the browser
- `commands.js`: the state sent to each window's UI and the commands it sends back; `menus.js`: the menu bar and toolbar menus; `overlays.js`: address bar suggestions, tab search, bookmark editor, folder menus; `toast.js`: the Undo bar
- `guard.js`: Guard's blocking rules and adblock engine; `private.js`: private and Tor windows, site permissions; `profiles.js`: profiles
- `data.js`: saving bookmarks, history and favicons; `autofill.js`: passwords, addresses and cards; `downloads.js`: downloads
- `player.js`: Bastion Player for YouTube; `archives.js`: saved pages and `.webarchive` files; `reading.js`: reading mode; `wallpaper.js`: new tab wallpaper
- `updater.js`: update checks and Install and Restart; `settings.js`: the Settings window; `import.js`: Import from other browsers
- `suggest.js`: address bar suggestion ranking (test: `node suggest.test.js`)
- `bookmarks.js`: bookmark and folder operations (test: `node bookmarks.test.js`)
- `logins.js`: which sites a saved login may fill (test: `node logins.test.js`)
- `importers.js`: reading other browsers' bookmarks, history and password exports (test: `node importers.test.js`)
- `youtube.js`: which video a YouTube address plays (test: `node youtube.test.js`); `errorpage.js`: error page text (test: `node errorpage.test.js`); `offline-game.js`: the offline page's game (test: `node offline-game.test.js`)
- `test/smoke.mjs`: end-to-end test of the real app (`npm run smoke`); `npm test` runs every unit test. GitHub runs both on each pull request (`.github/workflows/checks.yml`)
- `update.js`: release signature check and app swap for Install and Restart (test: `node update.test.js`); `build/release.js` makes the signed release zip
- `ui/`: browser chrome (`index.html`, `style.css`, `app.js`, `preload.js`), new-tab page and reading mode (`reader.html`, `reader.js`, `reader.css`), Settings and Welcome windows (`settings.html`, `welcome.html`, `settings.js`, `settings.css`)
