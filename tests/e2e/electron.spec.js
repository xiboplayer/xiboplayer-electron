// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <linuxnow@gmail.com>
/**
 * Electron e2e tests with Playwright: the real app on an X display.
 *
 * Run: pnpm run test:e2e:xvfb
 */

const { test, expect, _electron: electron } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAIN_JS = path.join(__dirname, '../../src/main.js');
const PORT = 18770 + (process.pid % 100);

let dir;
let electronApp;
let page;

// A new player without a CMS, in folders of its own: a real player on this
// machine is not touched. It ends up on the setup page.
test.beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xiboplayer-e2e-'));
  const env = { ...process.env, XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_DATA_HOME: path.join(dir, 'data') };
  delete env.WAYLAND_DISPLAY;
  electronApp = await electron.launch({
    args: [MAIN_JS, '--no-kiosk', '--ozone-platform=x11', `--port=${PORT}`],
    env,
  });
  page = await electronApp.firstWindow();
  await page.waitForURL(/\/player\/setup\.html/);
});

test.afterEach(async () => {
  await electronApp?.close();
  electronApp = null;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('shows the setup page on a new player', async () => {
  await expect(page).toHaveTitle(/setup/i);
  await expect.poll(() => electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
});

test('answers the page: version, system information and screenshot', async () => {
  const answers = await page.evaluate(async () => ({
    version: await window.electronAPI.getVersion(),
    info: await window.electronAPI.getSystemInfo(),
  }));
  expect(answers.version).toBe(require('../../package.json').version);
  expect(answers.info.totalMemory).toBeGreaterThan(0);
  // Null until the first frame is drawn; base64 of a JPEG starts with /9j/
  await expect.poll(() => page.evaluate(() => window.electronAPI.captureScreenshot())).toMatch(/^\/9j\//);
});

test('lets the page capture the screen without a dialog', async () => {
  const kinds = await page.evaluate(async () => {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
    const kinds = stream.getTracks().map((track) => track.kind);
    stream.getTracks().forEach((track) => track.stop());
    return kinds;
  });
  expect(kinds).toContain('video');
});

test('saves the settings of the setup page and no others', async () => {
  await page.evaluate(() => window.electronAPI.setConfig({ cmsUrl: 'https://test.example.com', allowShellCommands: true }));
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'config/xiboplayer/electron/config.json'), 'utf8'));
  expect(saved.cmsUrl).toBe('https://test.example.com');
  expect(saved.allowShellCommands).toBeFalsy();
});

test('reloads a page whose process dies', async () => {
  const reloaded = page.waitForEvent('domcontentloaded', { timeout: 15000 }).catch(() => null);
  await electronApp.evaluate(({ BrowserWindow }) => {
    process.kill(BrowserWindow.getAllWindows()[0].webContents.getOSProcessId(), 'SIGKILL');
  });
  await reloaded;
  await expect.poll(() => electronApp.evaluate(({ BrowserWindow }) => {
    const { webContents } = BrowserWindow.getAllWindows()[0];
    return !webContents.isCrashed() && webContents.getOSProcessId() > 0 && webContents.getTitle();
  }), { timeout: 15000 }).toMatch(/setup/i);
});
