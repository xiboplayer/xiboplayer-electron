# Changelog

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
