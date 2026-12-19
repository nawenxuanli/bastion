# Bastion privacy notice

Bastion is a free browser that runs on your Mac, published by nawenxuanli. Questions or requests about
your data: open an issue at https://github.com/nawenxuanli/bastion/issues.

Bastion has no accounts, no servers of its own, no analytics, no telemetry and no crash reporting. Nothing you do in
Bastion is sent to nawenxuanli, so nawenxuanli holds no personal data about you, from adults or children, to share,
sell, correct or delete. Your data stays on your Mac, where you can delete it yourself (see below).

## What Bastion keeps, on your Mac only

In `~/Library/Application Support/bastion-browser` (each extra profile in `Profiles/<id>`):

- History (the last 5,000 visits), bookmarks and folders, recently closed tabs and windows, open tabs (to restore them)
- Site icons of sites you visited
- Saved logins, addresses and cards: each encrypted with a key kept in the macOS Keychain; never stored unencrypted
- Cookies, site storage and cache, as every browser keeps them
- Guard settings per site, and Bastion's own settings
- Web archives you open: a copy of the page, plus files it loads (to show them offline), in `Archives`

Private and Tor windows keep nothing after they close.

**Importing** (File › Import, Settings or the welcome window) reads the other browser's bookmarks, history or
password export from your Mac, only when you ask, and adds them to the lists above. Nothing is sent anywhere. Bastion
reads copies of Chrome's, Brave's, Edge's, Arc's, Vivaldi's and Firefox's files and deletes the copies at once. A
password CSV holds your passwords unencrypted, so after importing Bastion offers to move it to the Trash.

## Requests Bastion makes on its own

- **Filter lists**, once a day: from `raw.githubusercontent.com` (EasyList, EasyPrivacy, uBlock Origin, Peter Lowe's
  and Ghostery's lists) and `adguardteam.github.io` (AdGuard's DNS filter). Only the list is asked for.
- **Search**: what you type in the address bar that isn't an address goes to DuckDuckGo when you press Return.
- **Site icons**: from the site you're visiting, as that site's page would ask for them.
- **Web archives with YouTube videos**, while online: the video's title, channel, length and picture, from YouTube.
  These requests carry no cookies, so YouTube can't tie them to your account.
- **Bastion Player**: a YouTube video, Short or playlist you open plays in Bastion's own page, in YouTube's
  privacy-enhanced player (`youtube-nocookie.com`); a live stream also shows YouTube's live chat. Bastion sends YouTube
  no cookies from this page, whatever Guard is set to, so YouTube can't link what you watch there to your account or
  past visits (it still sees your IP address, as any site does). Bastion asks YouTube for the video's title, channel and
  whether it's live, also without cookies, and tells YouTube's player it is embedded by Bastion's homepage (YouTube
  refuses to play otherwise). Videos whose owner allows no other players, and private lists (Watch Later, Liked videos, private playlists, which
  only their signed-in owner can see), open on YouTube itself. Choose Bastion Player,
  Ask Each Time or Open on YouTube in View › YouTube Videos. The playback speed you pick is kept on your computer.
- **Update checks**: at launch and once a day, Bastion asks GitHub (`api.github.com`) for the latest release of
  Bastion, without cookies. GitHub sees your IP address and Bastion's version; nothing else is sent. If there's a new
  version, Bastion tells you and can open its release page. Only if you choose Install and Restart does it download
  the release from GitHub (`github.com` and its download servers), without cookies; it never downloads or installs
  anything without that.
  Turn this off with Bastion › Check for Updates Automatically. GitHub's own privacy statement applies to its servers.
- **Tor windows**: Bastion starts the `tor` program installed on your Mac; their pages go through the Tor network.

Pages you visit make their own requests, which Guard filters as you set it.

## Deleting your data

- History › Clear Browsing History… (⇧⌘⌫), or delete single entries from History
- Clear Site Data (⌥⌘⌫), Clear Cookies (⌃⌘⌫), or per site: Guard › "Forget me when I close this site"
- File › Passwords & Autofill: delete any saved login, address or card
- Profiles › Delete Profile: deletes all of another profile's data
- Everything: quit Bastion and delete `~/Library/Application Support/bastion-browser`

## Third-party code

| Part | License |
|---|---|
| Electron and Chromium | MIT; Electron's and Chromium's licenses are in `Bastion.app/Contents/Resources` (`LICENSE.electron`, `LICENSES.chromium.html`), with this notice, the terms of use and Bastion's own `LICENSE` |
| @ghostery/adblocker-electron (and its packages) | MPL-2.0 |
| @mozilla/readability | Apache-2.0 |
| tldts-experimental | MIT |
| Filter lists | Downloaded at run time from their authors, not shipped with Bastion; each keeps its own license (among them GPL-3.0, CC BY-SA 3.0 and MPL-2.0) |

None of these collects data. Bastion uses the system's fonts, and its wallpapers and icons are drawn in its own code,
so no font or image needs a license.
