// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>

/** More failures than this within the window: a reload does not help */
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 10 * 60 * 1000;

const MAX_RETRY_DELAY_MS = 30000;

/** The page sends a heartbeat every 10 s (preload.js) */
const HEARTBEAT_CHECK_MS = 30000;
const MAX_MISSED_CHECKS = 4;

/**
 * Keep the player page alive: load it again when it fails to load, crashes or
 * hangs, and give up on the whole process when that keeps happening.
 *
 * @param {import('electron').BrowserWindow} window
 * @param {Object} options
 * @param {import('electron').App} options.app
 * @param {string} options.url - the player page
 * @param {boolean} options.checkHeartbeat - false while debugging: a breakpoint looks like a hang
 * @param {(why: string) => void} options.giveUp
 * @returns {{ heartbeat: () => void, isLoaded: () => boolean }} call `heartbeat` for every sign of life
 */
function watchPage(window, { app, url, checkHeartbeat, giveUp }) {
  const contents = window.webContents;
  let failures = [];
  let retryDelay = 1000;
  let missedChecks = null; // null: no heartbeat expected
  let recovering = false;
  let failed = false;
  let loaded = false;

  const later = (delay, action) => setTimeout(() => {
    if (!window.isDestroyed()) action();
  }, delay);

  /** @returns {boolean} true when it is worth going on */
  function countFailure(what) {
    const now = performance.now();
    failures = failures.filter((time) => now - time < FAILURE_WINDOW_MS);
    failures.push(now);
    if (failures.length <= MAX_FAILURES) return true;
    giveUp(`${failures.length} failures in ${FAILURE_WINDOW_MS / 60000} minutes, the last one: ${what}`);
    return false;
  }

  contents.on('render-process-gone', (_event, details) => {
    console.error('[Window] Render process gone:', details.reason, details.exitCode);
    if (details.reason === 'clean-exit') return;
    if (!countFailure(`page ${details.reason}`)) return;
    console.log('[Window] Reloading after crash...');
    later(3000, () => window.reload());
  });

  // Chromium starts a new GPU process by itself
  app.on('child-process-gone', (_event, details) => {
    if (details.type !== 'GPU' || details.reason === 'clean-exit') return;
    console.error('[Window] GPU process gone:', details.reason, details.exitCode);
    countFailure(`GPU process ${details.reason}`);
  });

  contents.on('did-fail-load', (_event, code, description, failedUrl, isMainFrame) => {
    const ABORTED = -3; // replaced by another navigation
    if (!isMainFrame || code === ABORTED) return;
    console.error(`[Window] Page failed to load: ${description} (${code}), next try in ${retryDelay / 1000} s`);
    missedChecks = null;
    failed = true;
    later(retryDelay, () => window.loadURL(url).catch(() => {}));
    retryDelay = Math.min(retryDelay * 2, MAX_RETRY_DELAY_MS);
  });
  contents.on('did-finish-load', () => {
    // Also sent for the browser's own error page
    loaded = !failed;
    failed = false;
    if (loaded) retryDelay = 1000;
  });

  if (checkHeartbeat) {
    // Count checks, not time: a computer that slept has not missed any
    setInterval(() => {
      if (missedChecks === null || ++missedChecks <= MAX_MISSED_CHECKS) return;
      missedChecks = 0;
      if (recovering) {
        giveUp('the page still does not respond after a reload');
        return;
      }
      console.error('[Window] The page does not respond, ending its process');
      recovering = true;
      // Not forcefullyCrashRenderer(): that writes a core dump first, which can take minutes
      const pid = contents.getOSProcessId();
      if (pid > 0) process.kill(pid, 'SIGKILL');
    }, HEARTBEAT_CHECK_MS);
  }

  return {
    heartbeat() {
      if (failed) return; // the error page
      missedChecks = 0;
      recovering = false;
    },
    isLoaded: () => loaded,
  };
}

module.exports = { watchPage };
