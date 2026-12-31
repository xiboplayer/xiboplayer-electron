# Changelog

## 0.7.27 (2026-12-31)

- @xiboplayer/* 0.7.27
- fix: start a layout only when the files of its widgets are here, so that no widget is missing
- fix: a layout whose time is over keeps its last picture until the next one is ready
- fix: keep the rotation going when a layout cannot be shown
- fix: keep a complete video file when its playback fails, instead of downloading it again
- fix: keep a looping video going, and show a widget that arrives late
- fix: play a layout pushed by the CMS until its time is over, then go on with the schedule
- fix: a layout that the CMS puts in the queue waits for its turn
- fix: send the CMS the screenshot that it asks for
- fix: run widgets only while they are seen
- fix: count every finished play exactly once, also the play that is cut when the player stops
- fix: keep CSS files in which the CMS put its own links, so that texts use the fonts of the CMS
- fix: PDFs with photographs need much less memory without a graphics card
- fix: the pages of a PDF follow each other without a white gap, each for its full time
- fix: each display shows its own layout of a synchronised event, and a single layout starts again on all of them together
- fix: a screen joins the lead of its own CMS, and the lead can change without a restart
- fix: say on an empty screen what the player waits for
- fix: save settings that come without the CMS address
- fix: answer a request for a part of a large file with the right bytes
- fix(electron): start the player with the Chromium sandbox
- fix(chromium): keep the browser's limit on history calls

## 0.7.26 (2026-12-31)

- @xiboplayer/* 0.7.26
- fix: show a layout that changed in the CMS under the same number, without a restart
- feat: obey the display setting "Expire Modified Layouts"

## 0.7.25 (2026-12-30)

- @xiboplayer/* 0.7.25
- fix: restart after updates on Rocky, skip unreadable certificates, document Debian
- fix!: check certificates by default and trust those of the system
- fix(capture): give the page itself when it asks to capture the screen
- fix: do not start two players at login
- fix: leave the answers of the local server as they are
- fix: never lose the display's identity over a damaged config.json
- fix: pointer after a reload, page log and stuck screenshots
- fix(packaging): restart a running player after an update
- fix: give the sync relay the port set in the CMS
- fix: run CMS commands that contain a pipe
- fix: keep the window on the player and limit what other sites get
- fix: keep secrets out of the log and config.json private
- fix: recover from a page that hangs, fails to load or keeps crashing
- fix: do not wait for a click when the port is taken
- fix: end the process when start-up fails
- fix(service): never stop restarting the player
- fix(rpm): do not claim to provide the bundled libraries

## Unreleased

### Breaking

- **The certificate of the CMS is always checked**, also by the local server that talks to it. Before upgrading a player whose CMS has a self-signed or private certificate, install that certificate on the computer: see "TLS Certificates" in CONFIG.md. `relaxSslCerts` is only for media and stream servers, and no longer for another port of the CMS host.

## 0.7.12 (2026-04-02)

### Bug Fixes

- **APP_VERSION from package.json** — No longer 3 independent hardcoded version constants. `main.js` and `server-standalone.js` both read from `package.json` at runtime.
- **Debug logging reverted** — `if (true)` reverted to `(isDev || level >= 2)`. Production logs no longer flooded with renderer debug output.
- **Stale dev path fixed** — `server-standalone.js` referenced the old `xiboplayer-pwa` repo; updated to SDK monorepo `packages/pwa`.
- **CI default-version synced** — Matched to 0.7.11.
- **Vitest excludes e2e** — Added `vitest.config.js` to prevent Playwright specs from running under vitest.
- **E2e tests use unique port** to avoid conflict with running players.
- **Bumped Playwright 1.59.1 and Electron 41.1.1**.

### Testing

- **20 unit tests** (Vitest) — `parseArgument`, IPC config allowlist, CORS headers, memory tuning tiers.
- **7 e2e tests** (Playwright) — App launch, window creation, IPC get-version, get-system-info, set-config allowlist, PWA page load, tray.
- First test suite for this repo.

### Infrastructure

- **Dependabot** added for npm + GitHub Actions.

## 0.7.11 (2026-03-31)

- chore: bump version to 0.7.11
- feat: optional XIBOPLAYER_DEBUG_PORT for CDP monitoring (FPS, memory)
