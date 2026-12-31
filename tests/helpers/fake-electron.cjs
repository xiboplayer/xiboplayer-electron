// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>
/**
 * Child process of run-main.js: loads the real src/main.js under Node with a
 * fake `electron` module, runs the test's steps and reports what happened.
 */
const Module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const opts = JSON.parse(process.env.RUN_MAIN_OPTIONS);
if (opts.bySystemd) process.env.SYSTEMD_EXEC_PID = String(process.pid);
const mainJs = path.join(__dirname, '../../src/main.js');
process.argv = [process.argv[0], mainJs, ...opts.args];

// Do not stay behind when the test run is gone
setTimeout(() => process.exit(98), 20000).unref();

// Make long timers testable: a delay of N ms fires after N / speed ms
const speed = opts.speed || 1;
for (const name of ['setTimeout', 'setInterval']) {
  const real = globalThis[name];
  globalThis[name] = (fn, ms, ...rest) => real(fn, (ms || 0) / speed, ...rest);
}

if (opts.machine) {
  const os = require('node:os');
  os.totalmem = () => opts.machine.ramGB * 1024 ** 3;
  os.cpus = () => Array(opts.machine.cpus).fill({});
}

// The graphics cards of the test and not those of this machine
if (opts.drmDir) {
  const SYSTEM = '/sys/class/drm';
  for (const name of ['readdirSync', 'readFileSync', 'readlinkSync', 'realpathSync']) {
    const real = fs[name];
    fs[name] = (file, ...rest) => real(
      String(file).startsWith(SYSTEM) ? opts.drmDir + String(file).slice(SYSTEM.length) : file, ...rest);
  }
}

const calls = { exit: null, quit: 0, relaunches: 0, autoLaunch: null, dialogs: [], openExternal: [], loads: [], reloads: 0, shown: 0, killed: 0, sent: [], js: [], switches: {}, result: undefined };
process.on('exit', (code) => {
  fs.writeSync(1, `\nRESULT:${JSON.stringify({ ...calls, code })}\n`);
});

const paths = { appData: process.env.XDG_CONFIG_HOME };
const ipc = {};
const app = Object.assign(new EventEmitter(), {
  setPath: (k, v) => { paths[k] = v; },
  getPath: (k) => paths[k],
  whenReady: () => Promise.resolve(),
  quit: () => { calls.quit++; process.exit(0); },
  exit: (code) => { calls.exit = code; process.exit(code); },
  relaunch: () => { calls.relaunches++; },
  requestSingleInstanceLock: () => opts.lock !== false,
  disableDomainBlockingFor3DAPIs() {},
  commandLine: { appendSwitch: (name, value) => { calls.switches[name] = value ?? true; } },
});

// Ending the page process is recorded and answered as Electron does
const PAGE_PID = 4194305;
const kill = process.kill.bind(process);
process.kill = (pid, signal) => {
  if (pid !== PAGE_PID || !signal) return kill(pid, signal);
  calls.killed++;
  win.webContents.emit('render-process-gone', {}, { reason: 'killed', exitCode: 9 });
  return true;
};

let win;
class BrowserWindow extends EventEmitter {
  constructor(options) {
    super();
    win = this;
    this.options = options;
    this.handlers = {};
    this.webContents = Object.assign(new EventEmitter(), {
      session: {
        webRequest: { onHeadersReceived: (f) => { this.handlers.headers = f; }, onBeforeSendHeaders() {} },
        serviceWorkers: new EventEmitter(),
        setPermissionRequestHandler: (f) => { this.handlers.permission = f; },
        setDisplayMediaRequestHandler() {},
      },
      setWindowOpenHandler: (f) => { this.handlers.open = f; },
      send: (...a) => { calls.sent.push(a); },
      insertCSS: async () => 'css', removeInsertedCSS: async () => {},
      executeJavaScript: async (code) => { calls.js.push(code); },
      capturePage: () => opts.captureHangs
        ? new Promise(() => {})
        : Promise.resolve({ toJPEG: () => Buffer.from('jpeg') }),
      getOSProcessId: () => PAGE_PID,
      openDevTools() {},
    });
  }
  loadURL(url) { calls.loads.push(url); return Promise.resolve(); }
  reload() { calls.reloads++; }
  show() { calls.shown++; }
  focus() {}
  isDestroyed() { return false; }
  isMinimized() { return false; }
  setAutoHideMenuBar() {}
  getTitle() { return ''; }
  static getAllWindows() { return win ? [win] : []; }
}

let trayMenu;
const electron = {
  app, BrowserWindow,
  ipcMain: { handle: (n, f) => { ipc[n] = f; }, on: (n, f) => { ipc[n] = f; }, removeAllListeners() {} },
  powerSaveBlocker: { start: () => 1, stop() {} },
  Menu: { buildFromTemplate: (t) => t, setApplicationMenu() {} },
  Tray: class { setContextMenu(menu) { this.menu = trayMenu = menu; } setToolTip() {} },
  dialog: { showErrorBox: (title) => { calls.dialogs.push(title); } },
  shell: { openExternal: (url) => { calls.openExternal.push(url); } },
  nativeImage: {},
};
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return electron;
  if (request === 'electron-auto-launch') return class { async enable() { calls.autoLaunch = true; } async disable() { calls.autoLaunch = false; } };
  return load.call(this, request, ...rest);
};

const wait = (ms) => new Promise((r) => { setTimeout(r, ms * speed); });
const until = async (check, ms = 5000) => {
  const end = performance.now() + ms;
  while (!check()) {
    if (performance.now() > end) throw new Error(`Timed out waiting for ${check}`);
    await wait(10);
  }
};

require(mainJs);

(async () => {
  const steps = new Function('require', `return (${opts.steps})`)(require);
  const player = `http://localhost:${opts.port}`;
  // An IPC event as sent by the player page itself
  const fromPlayer = { senderFrame: { url: `${player}/player/` } };
  calls.result = await steps({
    app, ipc, calls, wait, until, player, trayItem: (label) => trayMenu.find((item) => item.label === label), fromPlayer, arg: opts.arg,
    window: () => until(() => win).then(() => win),
    started: () => until(() => win && ipc['get-version']).then(() => win),
  });
  process.exit(0);
})().catch((err) => { console.error('STEPS FAILED', err); process.exit(99); });
