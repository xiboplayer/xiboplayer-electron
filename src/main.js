// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <linuxnow@gmail.com>

/**
 * xiboplayer - Electron Kiosk Wrapper
 *
 * Production-ready Electron wrapper that serves the PWA player
 * in a fullscreen kiosk mode with all necessary security and features.
 *
 * Architecture:
 * - Express server serves PWA dist files on localhost
 * - XMDS/REST proxy routes handle CMS CORS issues
 * - BrowserWindow loads the PWA from localhost (enables Service Worker)
 * - Preload script exposes minimal API for Electron-specific features
 * - Session-level CORS headers for direct CMS requests from the renderer
 */

const { app, BrowserWindow, ipcMain, powerSaveBlocker, Menu, Tray, dialog, nativeImage, desktopCapturer } = require('electron');
const path = require('path');
const fs = require('fs');
const { exec, execFile } = require('child_process');
const { promisify } = require('util');
const AutoLaunch = require('electron-auto-launch');
const { parseCommand } = require('./commands');
const { loadConfigFile, writeConfigFile } = require('./config-file');
const { isPlayerServer, isPlayerUrl, isWebUrl, mayRelaxCertificate } = require('./navigation');
const { watchPage } = require('./page-watch');
const { createSyncRelay, relayPort } = require('./sync-relay');

const execPromise = promisify(exec);
const execFilePromise = promisify(execFile);
const os = require('os');

/**
 * Parse a --key=value CLI argument.
 * @param {string} key - Argument name (without --)
 * @param {'string'|'int'} [type='string'] - Value type
 * @param {*} [defaultValue=null] - Default if not found
 */
function parseArgument(key, type = 'string', defaultValue = null) {
  const arg = process.argv.find(a => a.startsWith(`--${key}=`));
  if (!arg) return defaultValue;
  const value = arg.split('=').slice(1).join('=');
  return type === 'int' ? parseInt(value, 10) : value;
}

/**
 * Remove directories from an Electron session path.
 * @param {string} sessionDir - Base session directory
 * @param {string[]} dirNames - Subdirectory names to remove
 */
function clearSessionDirectories(sessionDir, dirNames) {
  for (const dir of dirNames) {
    try { fs.rmSync(path.join(sessionDir, dir), { recursive: true, force: true }); } catch (_) {}
  }
}

/** CORS response headers injected into all Electron webRequest responses */
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': ['*'],
  'Access-Control-Allow-Methods': ['GET, POST, PUT, DELETE, OPTIONS'],
  'Access-Control-Allow-Headers': ['Content-Type, SOAPAction, Authorization, Accept'],
  'Access-Control-Max-Age': ['86400'],
};
const CORS_HEADER_KEYS = new Set(Object.keys(CORS_HEADERS).map(k => k.toLowerCase()));

// Parse --instance=NAME early (before app paths are used)
const instanceName = parseArgument('instance', 'string', '');
const instanceSuffix = instanceName ? `electron-${instanceName}` : 'electron';

// XDG-compliant paths: config in ~/.config, data in ~/.local/share
// Config (config.json, preferences): ~/.config/xiboplayer/electron[-NAME]/
app.setPath('userData', path.join(app.getPath('appData'), 'xiboplayer', instanceSuffix));
// Session data (Cache, IndexedDB, Service Worker, cookies): ~/.local/share/xiboplayer/electron[-NAME]/
const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
app.setPath('sessionData', path.join(dataHome, 'xiboplayer', instanceSuffix));

// Did systemd start this very process? Then it also starts the next one.
const startedBySystemd = process.env.SYSTEMD_EXEC_PID === String(process.pid);

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/**
 * Process id of another copy that uses this instance's folders, or null.
 * The lock is also refused for a leftover file from before a power cut on a
 * machine that has since changed its host name. Give way only to a process
 * that is really there; the server port still keeps two copies apart.
 */
function findOtherCopy() {
  if (app.requestSingleInstanceLock()) return null;
  try {
    const lock = fs.readlinkSync(path.join(app.getPath('userData'), 'SingletonLock'));
    const [, host, pid] = lock.match(/^(.*)-(\d+)$/);
    return host === os.hostname() && isAlive(Number(pid)) ? Number(pid) : null;
  } catch (_) {
    return null;
  }
}

// Before anything is read or cleared in those folders
const otherCopy = findOtherCopy();
if (otherCopy) {
  console.error(`[App] Another copy of this instance is already running (process ${otherCopy})`);
  if (startedBySystemd) {
    // An exit now would only bring the next try, every few seconds for as long
    // as the other copy runs. Wait for its end and let systemd start afresh.
    console.log('[App] Waiting to take over from it');
    setInterval(() => {
      if (!isAlive(otherCopy)) app.exit(1);
    }, 5000);
  } else {
    app.exit(1);
  }
  return;
}
app.on('second-instance', () => {
  if (!mainWindow) return;
  mainWindow.show();
  mainWindow.focus();
});

// ─── GPU Detection & Selection ──────────────────────────────────────
// Detect available GPUs via /sys/class/drm and select the best one.
// Override: --gpu=nvidia|intel|amd|auto|/dev/dri/renderDNNN, config.gpu, XIBO_GPU env
const GPU_VENDORS = {
  '0x10de': { name: 'nvidia', label: 'NVIDIA',   rank: 3,  vaDriver: 'nvidia',   isVirtual: false },
  '0x1002': { name: 'amd',    label: 'AMD',      rank: 2,  vaDriver: 'radeonsi', isVirtual: false },
  '0x8086': { name: 'intel',  label: 'Intel',    rank: 1,  vaDriver: 'iHD',      isVirtual: false },
  // Virtual GPUs — detection finds them (they expose a DRM render node)
  // but hardware-accelerated Electron/Chromium ops fail at runtime with
  // EACCES on DRM_IOCTL_MODE_CREATE_DUMB. Ranked -1 so real GPUs always
  // win on hybrid setups (e.g. GPU passthrough to VM which reports real
  // vendor ID). On a pure-virtual setup we still select this GPU but
  // skip --render-node-override and force software rendering.
  '0x1af4': { name: 'virtio', label: 'virtio-GPU', rank: -1, vaDriver: null,    isVirtual: true },
  '0x1234': { name: 'qemu',   label: 'QEMU VGA',   rank: -1, vaDriver: null,    isVirtual: true },
  '0x15ad': { name: 'vmware', label: 'VMware SVGA', rank: -1, vaDriver: null,   isVirtual: true },
};

function detectGPUs() {
  const gpus = [];
  try {
    const drmEntries = fs.readdirSync('/sys/class/drm');
    const cards = drmEntries.filter(d => /^card\d+$/.test(d));
    for (const card of cards) {
      const devPath = `/sys/class/drm/${card}/device`;
      let vendor, device, driver;
      try {
        vendor = fs.readFileSync(`${devPath}/vendor`, 'utf8').trim();
        device = fs.readFileSync(`${devPath}/device`, 'utf8').trim();
      } catch (_) { continue; }
      try {
        driver = path.basename(fs.readlinkSync(`${devPath}/driver`));
      } catch (_) { driver = 'unknown'; }

      // Find the render node for this card by matching device paths
      const cardRealPath = fs.realpathSync(devPath);
      let renderNode = null;
      for (const rn of drmEntries.filter(d => d.startsWith('renderD'))) {
        try {
          if (fs.realpathSync(`/sys/class/drm/${rn}/device`) === cardRealPath) {
            renderNode = `/dev/dri/${rn}`;
            break;
          }
        } catch (_) {}
      }
      if (!renderNode) continue;

      // Check if this card has display connectors (DP, HDMI, eDP, VGA, etc.)
      // Cards with connectors drive actual displays; render-only GPUs have none.
      const hasDisplay = drmEntries.some(d =>
        d.startsWith(`${card}-`) && /-(DP|HDMI|eDP|VGA|DVI|DSI|LVDS)/.test(d)
      );

      const info = GPU_VENDORS[vendor] || { name: 'unknown', label: vendor, rank: 0, vaDriver: null, isVirtual: false };
      gpus.push({ card, vendor, device, driver, renderNode, hasDisplay, ...info });
    }
  } catch (_) {}
  return gpus;
}

function selectGPU(gpus, preference) {
  if (!preference || preference === 'auto') {
    // On hybrid GPU systems (Optimus/PRIME), the discrete GPU can't share
    // buffers with the display GPU on Wayland (dmabuf cross-device fails).
    // Prefer the GPU that has display connectors — it can composite directly.
    const displayGPUs = gpus.filter(g => g.hasDisplay);
    const renderOnly = gpus.filter(g => !g.hasDisplay);
    if (displayGPUs.length > 0 && renderOnly.length > 0) {
      // Hybrid system: pick the display GPU (safe default)
      displayGPUs.sort((a, b) => b.rank - a.rank);
      return displayGPUs[0];
    }
    // Single-GPU or all GPUs have displays: pick highest rank
    return [...gpus].sort((a, b) => b.rank - a.rank)[0] || null;
  }
  // Direct render node path: /dev/dri/renderDNNN
  if (preference.startsWith('/dev/dri/')) {
    return gpus.find(g => g.renderNode === preference) || null;
  }
  // Vendor name: nvidia, intel, amd
  return gpus.find(g => g.name === preference.toLowerCase()) || null;
}

const detectedGPUs = detectGPUs();
const gpuPreference = parseArgument('gpu') || process.env.XIBO_GPU || null;
// config.gpu is read later after config loads — apply override in setupGPU()

function setupGPU() {
  const pref = gpuPreference || config.gpu || 'auto';
  const gpu = selectGPU(detectedGPUs, pref);

  if (detectedGPUs.length > 0) {
    console.log(`[GPU] Detected: ${detectedGPUs.map(g => `${g.label} ${g.device} (${g.renderNode}${g.hasDisplay ? ', display' : ', render-only'}${g.isVirtual ? ', virtual' : ''})`).join(', ')}`);
  }
  if (gpu) {
    // On a virtual GPU, the render-node-override propagates a device
    // that supports DRM but not usable hardware acceleration — Chromium
    // then crashes with EACCES on MODE_CREATE_DUMB. Skip the override
    // so the software-rendering path kicks in. Opt out of this fallback
    // via XIBOPLAYER_FORCE_GPU=1 for operators with a working virgl pipe.
    const forceGpu = process.env.XIBOPLAYER_FORCE_GPU === '1';
    if (gpu.isVirtual && !forceGpu) {
      console.log(`[GPU] Selected: ${gpu.label} (virtual) → software rendering`);
    } else {
      console.log(`[GPU] Selected: ${gpu.label} ${gpu.device} → ${gpu.renderNode} (pref: ${pref})`);
      app.commandLine.appendSwitch('render-node-override', gpu.renderNode);
      if (gpu.vaDriver) {
        process.env.LIBVA_DRIVER_NAME = gpu.vaDriver;
        console.log(`[GPU] VA-API driver: ${gpu.vaDriver}`);
      }
    }
  } else if (pref !== 'auto') {
    console.warn(`[GPU] Requested "${pref}" not found — falling back to Chromium default`);
  }
  return gpu;
}

// Probe once at load time so we can branch the GPU-accel flag block
// below (which runs before app.whenReady() and therefore before
// setupGPU()). Same virtual-detection logic as setupGPU().
const selectedGpuIsVirtual = (() => {
  const pref = gpuPreference || 'auto';
  const gpu = selectGPU(detectedGPUs, pref);
  return gpu && gpu.isVirtual && process.env.XIBOPLAYER_FORCE_GPU !== '1';
})();

// GPU acceleration flags — must be set before app.whenReady()
// Confirmed by Electron maintainer (mitchchn): GPU flags ARE passed to
// zygote-spawned processes (electron/electron#50462, PR #50509).
// TODO: refactor to use @xiboplayer/proxy/hardware once ESM/CJS boundary is resolved
app.commandLine.appendSwitch('default-tile-width', '512');
app.commandLine.appendSwitch('default-tile-height', '512');
app.commandLine.appendSwitch('renderer-process-limit', '1');

if (selectedGpuIsVirtual) {
  // Virtual GPU (virtio-gpu, QEMU Bochs VBE, VMware SVGA). Hardware
  // acceleration fails at runtime with EACCES on MODE_CREATE_DUMB
  // (Boxes / libvirt / QEMU default). Force software rendering via
  // SwiftShader so Electron stays up instead of crash-looping.
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-gpu-compositing');
  app.commandLine.appendSwitch('disable-gpu-rasterization');
} else {
  app.commandLine.appendSwitch('ignore-gpu-blocklist');
  app.commandLine.appendSwitch('enable-gpu-rasterization');
  app.commandLine.appendSwitch('enable-zero-copy');
  app.commandLine.appendSwitch('gpu-rasterization-msaa-sample-count', '0');
  app.commandLine.appendSwitch('enable-features',
    'AcceleratedVideoDecodeLinuxGL,AcceleratedVideoDecodeLinuxZeroCopyGL,' +
    'VaapiVideoDecoder,VaapiVideoEncoder,VaapiOnNvidiaGPUs,' +
    'AcceleratedVideoEncoder,CanvasOopRasterization,' +
    'WaylandLinuxDrmSyncobj');
}

// Prevent GPU crash and renderer freeze when screen is locked/off
app.commandLine.appendSwitch('disable-gpu-watchdog');
app.commandLine.appendSwitch('disable-background-timer-throttling');

// Optional remote debugging port for monitoring (FPS, memory, tracing).
// NOT enabled by default — set XIBOPLAYER_DEBUG_PORT=9223 to activate.
// Security: binds to 127.0.0.1 only (local access).
// Usage:
//   systemctl --user set-environment XIBOPLAYER_DEBUG_PORT=9223
//   systemctl --user restart xiboplayer-electron
//   # ... monitor via CDP at http://localhost:9223 ...
//   systemctl --user unset-environment XIBOPLAYER_DEBUG_PORT
//   systemctl --user restart xiboplayer-electron
if (process.env.XIBOPLAYER_DEBUG_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', process.env.XIBOPLAYER_DEBUG_PORT);
  console.log(`[xiboplayer] Debug: CDP on port ${process.env.XIBOPLAYER_DEBUG_PORT} (127.0.0.1 only)`);
}

// Prevent permanent GPU fallback after SharedImageManager errors.
// Chrome's internal crash counter permanently switches to software rendering
// after too many GPU context losses. These flags allow indefinite GPU recovery.
app.disableDomainBlockingFor3DAPIs();
app.commandLine.appendSwitch('disable-gpu-process-crash-limit');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

// Adaptive memory tuning — scale V8 heap and raster threads to hardware.
// Player JS is lightweight; the big consumers are video decode buffers (VAAPI)
// and Chromium's GPU compositing, which we can't cap without losing HW accel.
const totalRAM_GB = Math.round(os.totalmem() / (1024 ** 3));
const cpuCount = os.cpus().length;

let maxOldSpaceMB, rasterThreads;
if (totalRAM_GB <= 1) {
  maxOldSpaceMB = 128;
  rasterThreads = 1;
} else if (totalRAM_GB <= 2) {
  maxOldSpaceMB = 192;
  rasterThreads = 2;
} else if (totalRAM_GB <= 4) {
  maxOldSpaceMB = 256;
  rasterThreads = Math.min(cpuCount, 2);
} else if (totalRAM_GB <= 8) {
  maxOldSpaceMB = 512;
  rasterThreads = Math.min(cpuCount, 4);
} else {
  maxOldSpaceMB = 768;
  rasterThreads = Math.min(cpuCount, 4);
}

app.commandLine.appendSwitch('js-flags', `--max-old-space-size=${maxOldSpaceMB}`);
app.commandLine.appendSwitch('num-raster-threads', String(rasterThreads));
console.log(`[Memory] ${totalRAM_GB}GB RAM, ${cpuCount} CPUs → V8 heap ${maxOldSpaceMB}MB, ${rasterThreads} raster threads`);

// Version — read from package.json to avoid drift
const APP_VERSION = require('../package.json').version;

// ─── Configuration ──────────────────────────────────────────────────
// Single config.json — sparse, user-provided overrides only.
// Defaults live here in code; generated values (hardwareKey) stay in
// PWA localStorage/IndexedDB.
const CONFIG_DEFAULTS = {
  cmsUrl: '',
  cmsKey: '',
  displayName: '',
  serverPort: 8765,
  kioskMode: true,
  autoLaunch: false,
  fullscreen: true,
  hideMouseCursor: true,
  preventSleep: true,
  allowShellCommands: false,
  logLevel: '',
  relaxSslCerts: true,
  gpu: 'auto',
  playerApiBase: '',
  width: 1920,
  height: 1080,
  controls: {
    keyboard: {
      debugOverlays: false,
      setupKey: false,
      playbackControl: false,
      videoControls: false,
    },
    mouse: {
      statusBarOnHover: false,
    },
  },
};

const configDir = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
const configFilePath = path.join(configDir, 'xiboplayer', instanceSuffix, 'config.json');
const pwaVersionPath = path.join(configDir, 'xiboplayer', instanceSuffix, '.pwa-version');

// Load config: defaults ← system template ← config.json on disk
const SYSTEM_CONFIG = '/usr/share/xiboplayer-electron/config.json';
let config = { ...CONFIG_DEFAULTS };
const stored = loadConfigFile(configFilePath);
if (stored.source === 'damaged') {
  // Not an unconfigured player: going on would show the setup page and could
  // end with the identity of this display lost.
  console.error(`[App] Not starting: ${configFilePath} is damaged and has no good copy. `
    + 'The display keeps its identity. Correct the file, or delete it to set the player up again.');
  app.exit(1);
  return;
}
if (stored.config) {
  Object.assign(config, stored.config);
  console.log(`[Config] Loaded from ${configFilePath}: cmsUrl=${config.cmsUrl || '(empty)'}`);
} else {
  // First run — copy system default config if available (RPM/DEB install)
  try {
    const sysConfig = JSON.parse(fs.readFileSync(SYSTEM_CONFIG, 'utf8'));
    writeConfigFile(configFilePath, sysConfig);
    Object.assign(config, sysConfig);
    console.log(`[Config] Created ${configFilePath} from ${SYSTEM_CONFIG}`);
  } catch (_) {
    // No system config — running from source or dev; use defaults
  }
}

// The file holds the CMS key: close files written before to other users too
try { fs.chmodSync(configFilePath, 0o600); } catch (_) { /* no file yet */ }

/**
 * Save updates to config.json — only persists keys already on disk
 * plus the new keys. Never injects defaults or generated values.
 */
function saveConfig(updates) {
  const { config: onDisk, source } = loadConfigFile(configFilePath);
  // Damaged while running, without a good copy: go back to what was read at
  // start. Deleted while running is a reset: do not bring the settings back.
  const existing = source === 'damaged' ? stored.config : onDisk;
  writeConfigFile(configFilePath, { ...existing, ...updates });
  Object.assign(config, updates);
}

/** Read the cached PWA version from .pwa-version file */
function readPwaVersion() {
  try { return fs.readFileSync(pwaVersionPath, 'utf8').trim(); } catch (_) { return ''; }
}

/** Write the PWA version to .pwa-version file */
function writePwaVersion(version) {
  fs.mkdirSync(path.dirname(pwaVersionPath), { recursive: true });
  fs.writeFileSync(pwaVersionPath, version);
}

// Auto-launch configuration
const autoLauncher = new AutoLaunch({
  name: 'xiboplayer',
  isHidden: false,
});

// Global state
let mainWindow = null;
let tray = null;
let expressServer = null;
let syncRelay = null;
let powerSaveBlockerId = null;
const isDev = process.argv.includes('--dev');
const noKiosk = process.argv.includes('--no-kiosk');

// Parse CLI arguments for auto-config injection (non-persistent, in-memory only)
const cliPort = parseArgument('server-port', 'int', null) || parseArgument('port', 'int', null);
const cliCmsUrl = parseArgument('cms-url');
const cliCmsKey = parseArgument('cms-key');
const cliDisplayName = parseArgument('display-name');
if (cliCmsUrl) config.cmsUrl = cliCmsUrl;
if (cliCmsKey) config.cmsKey = cliCmsKey;
if (cliDisplayName) config.displayName = cliDisplayName;
// Fixed for this run: a new serverPort in the settings counts after a restart
const serverPort = cliPort || config.serverPort;

// GPU selection — must run after config is loaded but before app.whenReady()
const selectedGPU = setupGPU();

// No CMS URL → unconfigured.
// Wipe stale session data so the PWA shows the setup screen
// instead of booting from a ghost config left by a previous session.
// Only when config.json itself says so, not when it had to be restored.
if (!config.cmsUrl && stored.source !== 'backup') {
  clearSessionDirectories(app.getPath('sessionData'), ['Local Storage', 'IndexedDB', 'Service Worker', 'Cache', 'Code Cache']);
  console.log('[Config] Unconfigured — cleared stale session data');
}

// An address without http(s):// cannot be used. Carry on without it, so that
// the player shows its stored settings or the setup page, not a dark screen.
if (config.cmsUrl && !isWebUrl(config.cmsUrl)) {
  console.error(`[Config] Ignoring cmsUrl, it must start with http:// or https://: ${config.cmsUrl}`);
  config.cmsUrl = '';
}

// Parse --pwa-path=/path/to/dist for local development builds
const pwaPathArg = parseArgument('pwa-path');

/**
 * Get the path to PWA dist files.
 * Priority: --pwa-path CLI arg > node_modules (production / installed)
 */
function getPwaPath() {
  if (pwaPathArg) return pwaPathArg;
  return path.join(__dirname, '../node_modules/@xiboplayer/pwa/dist');
}

/**
 * Track the bundled PWA version.  On version change, only clear Code Cache
 * (V8 bytecode compiled from old JS — can cause crashes with new code).
 * Service Worker and Cache are NOT wiped: the SW self-updates on install,
 * media lives in ContentStore/IndexedDB, and the kiosk may be offline.
 */
async function clearStaleServiceWorker() {
  try {
    const pwaPath = getPwaPath();
    const pkgPath = path.join(pwaPath, '../package.json');
    const pwaVersion = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version;
    const lastVersion = readPwaVersion();

    if (lastVersion && lastVersion !== pwaVersion) {
      console.log(`[SW-Clean] PWA version changed: ${lastVersion} → ${pwaVersion}`);
      const sessionDir = app.getPath('sessionData');
      // Only clear Code Cache — V8 bytecode compiled from old JS
      clearSessionDirectories(sessionDir, ['Code Cache']);
      console.log('[SW-Clean] Cleared Code Cache (SW and media cache preserved)');
    } else if (!lastVersion) {
      console.log(`[SW-Clean] First run, recording PWA version ${pwaVersion}`);
    }
    writePwaVersion(pwaVersion);
  } catch (err) {
    console.warn('[SW-Clean] Version check failed (non-fatal):', err.message);
  }
}

/**
 * Create and configure the Express server to serve PWA files.
 * Uses @xiboplayer/proxy for CORS proxy routes and PWA static serving.
 */
async function createExpressServer() {
  const pwaPath = getPwaPath();

  console.log(`[Express] PWA path: ${pwaPath}`);
  console.log(`[Express] Starting server on port: ${serverPort}`);

  // Extract PWA config — shared helper filters out common shell keys,
  // we only add Electron-specific extras here.
  const { extractPwaConfig, computeCmsId } = await import('@xiboplayer/utils/config');
  const pwaConfig = extractPwaConfig(config, ['autoLaunch', 'allowShellCommands']);

  // Inject CMS ID for per-CMS cache namespacing
  if (pwaConfig && config.cmsUrl) {
    const cmsId = computeCmsId(config.cmsUrl);
    if (cmsId) pwaConfig.cmsId = cmsId;
  }

  // relaxSslCerts is handled by the webContents 'certificate-error' handler
  // (see createWindow) which selectively accepts self-signed certs for media
  // streams while keeping CMS connections strict. Do NOT set
  // NODE_TLS_REJECT_UNAUTHORIZED=0 here — it disables TLS for ALL Node.js
  // requests including the proxy's CMS API calls.
  const { createProxyApp, attachSyncRelay, advertiseSyncService, migrateContentCache } = await import('@xiboplayer/proxy');
  // One-time migration: hardlink old per-instance cache to shared cache (remove after v0.7.3)
  const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  migrateContentCache(dataHome);

  // ContentStore media cache — shared across all instances on the same machine.
  // Same CMS content stored once, not per-instance. Browser data (sessionData)
  // remains instance-specific. Per-CMS isolation via {cmsId} subdirectory.
  const dataDir = path.join(dataHome, 'xiboplayer', 'shared');

  // Forward proxy logs to renderer DevTools via IPC.
  // The sink receives { level, name, args } from @xiboplayer/utils logger.
  const onLog = ({ level, name, args }) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('proxy-log', { level, name, args });
    }
  };

  const expressApp = createProxyApp({
    pwaPath, appVersion: APP_VERSION,
    pwaConfig,
    configFilePath, dataDir, onLog,
    allowShellCommands: !!config.allowShellCommands,
  });

  // Start server. A sync lead's relay has its own port (see applySyncSettings);
  // only when the group uses this very port must the server be on the network.
  const relayHere = config.sync?.isLead && relayPort(config.sync, serverPort) === null;
  const listenAddress = config.listenAddress || (relayHere ? '0.0.0.0' : 'localhost');
  expressServer = expressApp.listen(serverPort, listenAddress);
  try {
    await new Promise((resolve, reject) => {
      expressServer.once('listening', resolve);
      expressServer.once('error', reject);
    });
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      console.error(`[Express] Port ${serverPort} is already in use. Try --port=XXXX`);
      // The box waits for a click, so only where somebody can give one
      if (isDev) {
        dialog.showErrorBox(
          'Port in use',
          `Port ${serverPort} is already in use.\nTry running with --port=XXXX or stop the other process.`
        );
      }
    }
    throw err;
  }
  expressServer.on('error', (err) => console.error('[Express] Server error:', err));

  console.log(`[Express] Server running on http://${listenAddress}:${serverPort}`);
  attachSyncRelay(expressServer, { secret: config.sync?.cmsKey || config.cmsKey });

  syncRelay = createSyncRelay(attachSyncRelay);
  await applySyncSettings();

  // Advertise sync relay via mDNS if this is a lead
  if (config.sync?.isLead && config.sync?.syncGroupId) {
    const port = relayPort(config.sync, serverPort) ?? serverPort;
    advertiseSyncService({ port, syncGroupId: String(config.sync.syncGroupId), displayId: config.hardwareKey || 'unknown' });
    console.log(`[Express] mDNS: advertising sync group ${config.sync.syncGroupId} on port ${port}`);
  }

  return serverPort;
}

/**
 * Start, move or stop the sync relay to match the settings. The CMS can make
 * this player the lead of a group, or change the group, at any time.
 */
async function applySyncSettings() {
  const port = relayPort(config.sync, serverPort);
  await syncRelay.apply(port, config.sync?.cmsKey || config.cmsKey);
  if (config.sync?.isLead && port === null && expressServer.address()?.address !== '0.0.0.0') {
    console.warn(`[Sync] The group uses port ${serverPort}; restart the player to open it to the other screens`);
  }
}

// ─── Start-up failures ──────────────────────────────────────────────
// Nobody is there to notice a player that runs with nothing on the screen.
// End the process instead, so that systemd starts it again.
const START_DEADLINE_MS = 60000;
let startDeadline = null;
let page = null;

function failStart(err) {
  console.error('[App] Start-up failed:', err);
  app.exit(1);
}

/** Start the player again after it has been running */
function restartPlayer(why) {
  console.error('[App] Restarting the player:', why);
  if (!startedBySystemd) app.relaunch();
  app.exit(1);
}

/** (Re)start the time allowed until the window is on the screen */
function armStartDeadline() {
  clearTimeout(startDeadline);
  startDeadline = setTimeout(() => {
    if (page?.isLoaded()) {
      console.warn('[Window] Page loaded but never reported ready, showing it anyway');
      showWindow();
    } else {
      failStart(new Error(`nothing on the screen after ${START_DEADLINE_MS / 1000} s`));
    }
  }, START_DEADLINE_MS);
}

/** Put the window on the screen; does nothing the second time */
function showWindow() {
  if (startDeadline === null) return;
  clearTimeout(startDeadline);
  startDeadline = null;
  mainWindow.show();

  // Hide mouse cursor after inactivity (digital signage mode)
  if (config.hideMouseCursor) {
    setupCursorHiding();
  }
}

/**
 * Create the main browser window with kiosk mode settings
 */
function createWindow() {
  const kioskMode = noKiosk ? false : config.kioskMode;
  const fullscreen = config.fullscreen;
  const { width, height } = config;

  console.log(`[Window] Creating window (kiosk: ${kioskMode}, fullscreen: ${fullscreen}, dev: ${isDev})`);

  mainWindow = new BrowserWindow({
    width,
    height,
    fullscreen,
    kiosk: kioskMode,
    frame: !kioskMode,
    autoHideMenuBar: true,
    backgroundColor: '#000000',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Allow service worker registration from localhost
      // webSecurity stays enabled (default) - CORS handled via proxy + session headers
    },
  });

  // ─── Session-level CORS handling ────────────────────────────────────
  // 1. Intercept OPTIONS preflight requests and return 200 with CORS headers
  //    (the CMS may not handle OPTIONS, which causes CORS preflight failures)
  // 2. Add CORS headers to all other responses from external servers
  mainWindow.webContents.session.webRequest.onBeforeSendHeaders(
    { urls: ['*://*/*'] },
    (details, callback) => {
      // For OPTIONS preflight requests to external servers, we let them through
      // but will fix the response in onHeadersReceived
      callback({ requestHeaders: details.requestHeaders });
    }
  );

  mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    // The player's own server decides itself who may read its answers
    if (isPlayerServer(details.url, serverPort)) {
      callback({});
      return;
    }

    const headers = details.responseHeaders || {};

    // Remove any existing CORS headers to prevent duplication
    // (e.g. SWAG/nginx already adds Access-Control-Allow-Origin: *,
    //  and a second * from us makes the browser reject the response)
    for (const key of Object.keys(headers)) {
      if (CORS_HEADER_KEYS.has(key.toLowerCase())) delete headers[key];
    }

    // Set CORS headers (single source of truth)
    Object.assign(headers, CORS_HEADERS);

    // For OPTIONS preflight responses that return non-2xx status,
    // override to 200 so the browser CORS check passes
    if (details.method === 'OPTIONS' && details.statusCode >= 400) {
      callback({
        responseHeaders: headers,
        statusLine: 'HTTP/1.1 200 OK',
      });
      return;
    }

    callback({ responseHeaders: headers });
  });

  console.log('[Session] CORS headers and preflight handling configured');

  // ─── Accept invalid certificates for media/stream URLs ──────────────
  // Digital signage often loads HLS streams or media from servers with
  // self-signed or expired certificates. Enabled by default (relaxSslCerts: true)
  // because self-signed certs on media streams are common in signage deployments.
  // Set to false in config.json to enforce strict SSL for all URLs.
  // CMS API calls always require valid certificates regardless of this setting.
  if (config.relaxSslCerts) {
    const certWarned = new Set(); // Deduplicate: warn once per host

    app.on('certificate-error', (event, _webContents, url, error, _certificate, callback) => {
      // config.cmsUrl is read each time: it changes when the player is set up
      if (!mayRelaxCertificate(url, config.cmsUrl)) {
        callback(false);
        return;
      }
      // Accept invalid certs for media/stream URLs — warn once per host
      event.preventDefault();
      callback(true);

      const urlHost = new URL(url).host;
      if (!certWarned.has(urlHost)) {
        certWarned.add(urlHost);
        console.warn(`[Security] Accepted invalid certificate for media URL: ${url} (${error})`);
        // Notify renderer to show warning in overlay
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('cert-warning', { url, host: urlHost, error });
        }
      }
    });

    console.log('[Session] Certificate handling configured (relaxSslCerts: media streams permissive, CMS: strict)');
  }

  // ─── Forward Service Worker console logs to main process ────────────
  // SW logs don't appear in webContents.on('console-message'). This
  // captures them so they show up in /tmp/electron-pwa.log alongside
  // renderer logs, making download/chunk debugging visible.
  mainWindow.webContents.session.serviceWorkers.on('console-message', (_event, details) => {
    const level = details.logLevel || 'info';
    const prefix = level === 'error' ? '[SW ERROR]' : level === 'warning' ? '[SW WARN]' : '[SW]';
    console.log(`${prefix} ${details.message}`);
  });

  // ─── Auto-approve permissions (no dialogs in kiosk mode) ─────────────
  // Camera, microphone and location only for the player itself, not for the
  // web sites a layout shows.
  mainWindow.webContents.session.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    const forAnySite = ['mediaKeySystem', 'fullscreen'];
    const forPlayer = ['geolocation', 'notifications', 'media'];
    callback(forAnySite.includes(permission)
      || (forPlayer.includes(permission) && isPlayerUrl(details?.requestingUrl, serverPort)));
  });

  // ─── Auto-approve screen capture (no permission dialog) ──────────────
  // If the PWA calls getDisplayMedia() (e.g. before electronAPI is ready),
  // auto-select the BrowserWindow as the capture source instead of showing
  // Chrome's screen-sharing picker dialog.
  mainWindow.webContents.session.setDisplayMediaRequestHandler(async (_request, callback) => {
    const sources = await desktopCapturer.getSources({ types: ['window'] });
    // Prefer our own window; fall back to first available source
    const selfSource = sources.find(s => s.name === mainWindow.getTitle()) || sources[0];
    callback({ video: selfSource, audio: 'loopback' });
  });

  // Application menu — accelerators work on Wayland (unlike globalShortcut)
  const menuTemplate = [
    {
      label: 'Player',
      submenu: [
        { label: 'Reload', accelerator: 'CmdOrCtrl+Shift+R', click: () => mainWindow.reload() },
        { type: 'separator' },
        {
          label: 'Restart',
          click: () => { app.relaunch(); app.isQuitting = true; app.quit(); },
        },
        {
          label: 'Exit Player',
          accelerator: 'CmdOrCtrl+Q',
          click: () => { app.isQuitting = true; app.quit(); },
        },
      ],
    },
  ];
  if (isDev) {
    menuTemplate.push({
      label: 'Dev',
      submenu: [
        { label: 'Toggle DevTools', accelerator: 'CmdOrCtrl+Shift+I', click: () => mainWindow.webContents.toggleDevTools() },
      ],
    });
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate));
  mainWindow.setAutoHideMenuBar(true);

  // Load PWA from local server at /player/
  // In dev mode, enable DEBUG logging via URL param (logger defaults to WARNING)
  const logLevel = isDev ? 'DEBUG' : (config.logLevel || '');
  const logParam = logLevel ? `?logLevel=${logLevel}` : '';
  const url = `http://localhost:${serverPort}/player/${logParam}`;

  console.log(`[Window] Loading URL: ${url}`);

  // CMS config injection is now handled server-side by @xiboplayer/proxy.
  // The proxy injects a <script> into index.html that pre-seeds localStorage
  // before the PWA loads, eliminating the race condition with did-finish-load.

  page = watchPage(mainWindow, { app, url, checkHeartbeat: !isDev, giveUp: restartPlayer });
  ipcMain.removeAllListeners('heartbeat');
  ipcMain.on('heartbeat', page.heartbeat);

  // A failure is handled by the page watch
  mainWindow.loadURL(url).catch(() => {});

  // Show window when ready
  armStartDeadline();
  mainWindow.once('ready-to-show', showWindow);

  // Let Alt+F4 / window-manager close quit cleanly
  mainWindow.on('close', () => {
    app.isQuitting = true;
  });

  // Open DevTools in dev mode
  if (isDev) {
    mainWindow.webContents.openDevTools();
  }

  // ─── Navigation protection ─────────────────────────────────────────
  // Allow navigation within the local server (including setup.html, index.html)
  // Block navigation to external URLs
  const blockForeign = (event, navUrl) => {
    if (isPlayerUrl(navUrl, serverPort)) return;
    console.log('[Window] Blocked navigation to:', navUrl);
    event.preventDefault();
  };
  mainWindow.webContents.on('will-navigate', blockForeign);
  // Redirects inside a web page widget are its own business
  mainWindow.webContents.on('will-redirect', (event) => {
    if (event.isMainFrame) blockForeign(event, event.url);
  });

  // New windows never open. Outside kiosk mode a web link goes to the browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if ((isDev || !kioskMode) && isWebUrl(url)) {
      require('electron').shell.openExternal(url);
    } else {
      console.log('[Window] Blocked new window:', url);
    }
    return { action: 'deny' };
  });

  // Log renderer console output to main process console (useful for debugging)
  mainWindow.webContents.on('console-message', ({ level, message }) => {
    if (isDev || level === 'warning' || level === 'error') {
      // Filter out upstream XMR framework bug: console.debug(event) logs "[object MessageEvent]"
      if (message === '[object MessageEvent]') return;
      const prefix = level === 'error' ? '[Renderer ERROR]' : level === 'warning' ? '[Renderer WARN]' : '[Renderer]';
      console.log(`${prefix} ${message}`);
    }
  });


  return mainWindow;
}

/**
 * Setup cursor hiding after 5 seconds of mouse inactivity
 */
function setupCursorHiding() {
  let cursorTimeout = null;
  let cursorHidden = false;
  let cursorCssKey = null;

  const hideCursor = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.insertCSS('html.cursor-hidden, html.cursor-hidden * { cursor: none !important; }')
        .then((key) => {
          cursorCssKey = key;
          mainWindow.webContents.executeJavaScript('document.documentElement.classList.add("cursor-hidden")');
          cursorHidden = true;
        })
        .catch(() => {});
    }
  };

  const showCursor = () => {
    if (cursorHidden && mainWindow && !mainWindow.isDestroyed()) {
      if (cursorCssKey) {
        mainWindow.webContents.removeInsertedCSS(cursorCssKey).catch(() => {});
        cursorCssKey = null;
      }
      mainWindow.webContents.executeJavaScript('document.documentElement.classList.remove("cursor-hidden")')
        .catch(() => {});
      cursorHidden = false;
    }
  };

  const resetCursorTimeout = () => {
    showCursor();
    clearTimeout(cursorTimeout);
    cursorTimeout = setTimeout(hideCursor, 5000);
  };

  // Inject mousemove listener into the renderer page
  mainWindow.webContents.on('did-finish-load', () => {
    mainWindow.webContents.executeJavaScript(`
      document.addEventListener('mousemove', () => {
        if (window.electronAPI && window.electronAPI.resetCursorTimeout) {
          window.electronAPI.resetCursorTimeout();
        }
      });
    `).catch(() => {});

    // A new page has lost the hidden state; without a mouse nothing else restores it
    cursorHidden = false;
    cursorCssKey = null;
    resetCursorTimeout();
  });

  ipcMain.on('reset-cursor-timeout', resetCursorTimeout);

  // Start initial timeout
  cursorTimeout = setTimeout(hideCursor, 5000);
}

/**
 * Prevent system display from sleeping (digital signage must stay on)
 */
function preventSystemSleep() {
  if (config.preventSleep) {
    powerSaveBlockerId = powerSaveBlocker.start('prevent-display-sleep');
    console.log(`[PowerSaver] Display sleep prevented (ID: ${powerSaveBlockerId})`);
  }
}

/**
 * Create system tray with control menu
 */
function createSystemTray() {
  const iconPath = path.join(__dirname, '../resources/icon.png');

  try {
    tray = new Tray(iconPath);
  } catch (err) {
    // Tray creation can fail in headless environments
    console.warn('[Tray] Failed to create system tray:', err.message);
    return;
  }

  const contextMenu = Menu.buildFromTemplate([
    {
      label: `xiboplayer v${APP_VERSION}`,
      enabled: false,
    },
    { type: 'separator' },
    {
      label: 'Show Player',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: 'Reload Player',
      click: () => {
        if (mainWindow) {
          mainWindow.reload();
        }
      },
    },
    {
      label: 'Restart Player',
      click: () => {
        app.relaunch();
        app.isQuitting = true;
        app.quit();
      },
    },
    { type: 'separator' },
    {
      label: 'Configuration',
      click: () => {
        showConfigDialog();
      },
    },
    {
      label: 'Toggle DevTools',
      visible: isDev,
      click: () => {
        if (mainWindow) {
          mainWindow.webContents.toggleDevTools();
        }
      },
    },
    {
      label: 'Auto-start on Boot',
      type: 'checkbox',
      checked: config.autoLaunch,
      click: async (menuItem) => {
        menuItem.checked = await toggleAutoLaunch(menuItem.checked);
        tray.setContextMenu(contextMenu); // shows the change on Linux
      },
    },
    { type: 'separator' },
    {
      label: 'Exit Player',
      click: () => {
        app.isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.setToolTip(`xiboplayer v${APP_VERSION}`);
}

/** Is the systemd service of one of our packages (RPM, DEB) enabled? */
async function isServiceEnabled() {
  const enabled = await Promise.all(['xiboplayer-electron.service', 'xiboplayer.service'].map((unit) => (
    execFilePromise('systemctl', ['--user', 'is-enabled', unit], { timeout: 5000 }).then(() => true, () => false)
  )));
  return enabled.includes(true);
}

/**
 * Start the player at login, unless the systemd service does: two copies
 * would compete for the screen.
 * @returns {Promise<boolean>} whether the login entry is there
 */
async function enableAutoLaunch() {
  if (await isServiceEnabled()) {
    await autoLauncher.disable(); // it may be there from before
    console.log('[AutoLaunch] Not used: the systemd service starts the player');
    return false;
  }
  await autoLauncher.enable();
  return true;
}

/**
 * Toggle auto-launch on system boot
 * @returns {Promise<boolean>} the new state
 */
async function toggleAutoLaunch(enable) {
  try {
    const enabled = enable && await enableAutoLaunch();
    if (!enable) await autoLauncher.disable();
    saveConfig({ autoLaunch: enabled });
    console.log(`[AutoLaunch] ${enabled ? 'Enabled' : 'Disabled'}`);
    return enabled;
  } catch (error) {
    console.error('[AutoLaunch] Error:', error);
    return !enable;
  }
}

/**
 * Show configuration dialog
 */
function showConfigDialog() {
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'Configuration',
    message: 'xiboplayer Configuration',
    detail: `CMS URL: ${config.cmsUrl || 'Not set (configured in PWA setup)'}
Server Port: ${config.serverPort}
Kiosk Mode: ${config.kioskMode ? 'Enabled' : 'Disabled'}
Version: ${APP_VERSION}

Configuration is managed through the PWA setup page.
Config file: ${configFilePath}

User data: ${app.getPath('userData')}`,
    buttons: ['OK', 'Open Config Folder'],
  }).then((result) => {
    if (result.response === 1) {
      require('electron').shell.openPath(app.getPath('userData'));
    }
  });
}

/**
 * Setup global keyboard shortcuts
 */
function setupKeyboardShortcuts() {
  // Use before-input-event for shortcuts not covered by Menu accelerators.
  // (globalShortcut silently fails on Wayland)
  if (!mainWindow) return;

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if ((input.control || input.meta) && input.shift && input.key === 'F12') {
      console.log('[Shortcut] Showing system tray menu');
      if (tray) tray.popUpContextMenu();
      event.preventDefault();
    }
  });
}

/** Accept messages only from the player's own page */
function fromPlayer(name, handler) {
  return (event, ...args) => {
    if (isPlayerUrl(event.senderFrame?.url, serverPort)) return handler(event, ...args);
    console.warn(`[IPC] Refused ${name} from ${event.senderFrame?.url}`);
    return null;
  };
}

/**
 * Setup IPC handlers for communication with the renderer process
 */
function setupIpcHandlers() {
  const handle = (name, handler) => ipcMain.handle(name, fromPlayer(name, handler));
  const on = (name, handler) => ipcMain.on(name, fromPlayer(name, handler));

  // Get Electron-side configuration
  handle('get-config', () => {
    return {
      cmsUrl: config.cmsUrl,
      serverPort: config.serverPort,
    };
  });

  // Set Electron-side configuration (persists to config.json)
  handle('set-config', (_event, updates) => {
    const allowed = ['cmsUrl', 'cmsKey', 'displayName', 'serverPort', 'sync', 'apiClientId', 'apiClientSecret'];
    const filtered = {};
    for (const key of allowed) {
      if (updates[key] !== undefined) filtered[key] = updates[key];
    }
    if (Object.keys(filtered).length > 0) {
      saveConfig(filtered);
      // Names only: several values are secret, some of them inside `sync`
      console.log('[Config] Configuration updated:', Object.keys(filtered).join(', '));
      applySyncSettings();
    }
    return true;
  });

  // Get system information for hardware key generation
  handle('get-system-info', () => {
    const os = require('os');
    // Skip virtual/tunnel interfaces — only real LAN adapters
    const skipIfaceRe = /^(lo|wg|tun|tap|docker|br-|veth|podman|virbr)/;
    const nets = os.networkInterfaces();
    let macAddress = 'n/a';
    let lanIpAddress = '';
    for (const [name, iface] of Object.entries(nets)) {
      if (skipIfaceRe.test(name)) continue;
      for (const cfg of iface) {
        if (cfg.internal) continue;
        if (macAddress === 'n/a' && cfg.mac && cfg.mac !== '00:00:00:00:00:00') {
          macAddress = cfg.mac;
        }
        if (!lanIpAddress && cfg.family === 'IPv4') {
          lanIpAddress = cfg.address;
        }
      }
    }
    return {
      platform: process.platform,
      arch: process.arch,
      cpus: os.cpus().length,
      hostname: os.hostname(),
      totalMemory: os.totalmem(),
      macAddress,
      lanIpAddress,
      electronVersion: process.versions.electron,
      chromeVersion: process.versions.chrome,
    };
  });

  // Capture screenshot using Electron's native API
  // Much better than html2canvas: captures everything including video frames,
  // composited layers, WebGL, etc. with zero DOM manipulation.
  handle('capture-screenshot', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return null;
    }

    let timer;
    try {
      // The page takes no new screenshot until this one is answered
      const image = await Promise.race([
        mainWindow.webContents.capturePage(),
        new Promise((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('no picture after 10 s')), 10000);
        }),
      ]);
      // Return as JPEG base64 (matches XMDS submitScreenShot format)
      const jpegBuffer = image.toJPEG(80);
      return jpegBuffer.toString('base64');
    } catch (error) {
      console.error('[Screenshot] Capture failed:', error.message);
      return null;
    } finally {
      clearTimeout(timer);
    }
  });

  // Get app version
  handle('get-version', () => {
    return APP_VERSION;
  });

  // Execute shell command (CMS widget/display commands)
  // commandString arrives in CMS format: "shell|actual_command" or bare "actual_command"
  handle('execute-shell-command', async (_event, { commandString }) => {
    if (!config.allowShellCommands) {
      console.warn('[Shell] Shell commands disabled (set allowShellCommands: true)');
      return { success: false, reason: 'Shell commands disabled' };
    }
    const { cmd, reason } = parseCommand(commandString);
    if (!cmd) return { success: false, reason };

    // Commands and their output can hold passwords: log only the program
    const program = cmd.split(/\s+/)[0];
    const label = program.includes('=') ? '(command)' : program;
    console.log('[Shell] Executing:', label);
    try {
      const { stdout, stderr } = await execPromise(cmd, { timeout: 30000 });
      console.log('[Shell] OK:', label);
      return { success: true, stdout: stdout.trim(), stderr: stderr.trim() };
    } catch (error) {
      console.error('[Shell] Failed:', label, error.signal || `exit code ${error.code}`);
      return { success: false, reason: error.message };
    }
  });

  // Reload the player
  on('reload-player', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.reload();
    }
  });

  // Restart the application
  on('restart-app', () => {
    app.relaunch();
    app.isQuitting = true;
    app.quit();
  });
}

/**
 * Application initialization
 */
app.whenReady().then(async () => {
  armStartDeadline();
  console.log(`[App] Starting xiboplayer v${APP_VERSION}`);
  if (instanceName) console.log(`[App] Instance: ${instanceName}`);
  console.log(`[App] User data path: ${app.getPath('userData')}`);
  console.log(`[App] Development mode: ${isDev}`);
  console.log(`[App] Kiosk mode: ${!noKiosk}`);
  console.log(`[App] Electron: ${process.versions.electron}, Chrome: ${process.versions.chrome}`);

  // Create Express server to serve PWA files
  await createExpressServer();

  // Clear stale Service Worker when bundled PWA version changes.
  // A version mismatch means the SW may cache index.html referencing
  // content-hashed assets (main-XXXX.js) that no longer exist in the
  // new build — Express would serve HTML fallback → MIME type error
  // → black screen.  Clearing only on version change preserves offline
  // capability during normal operation.
  await clearStaleServiceWorker();

  // Create main window
  createWindow();

  // Setup system integrations
  setupIpcHandlers();
  for (const setup of [preventSystemSleep, createSystemTray, setupKeyboardShortcuts]) {
    try {
      setup();
    } catch (err) {
      // The player works without these
      console.error(`[App] ${setup.name} failed:`, err);
    }
  }

  // Setup auto-launch if enabled
  if (config.autoLaunch) {
    try {
      await enableAutoLaunch();
    } catch (err) {
      console.warn('[AutoLaunch] Failed to enable:', err.message);
    }
  }

  console.log('[App] xiboplayer started successfully');
}).catch(failStart);

/**
 * macOS specific: Re-create window when dock icon is clicked
 */
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

/**
 * Cleanup on quit
 */
app.on('will-quit', () => {
  // Stop power save blocker
  if (powerSaveBlockerId !== null) {
    powerSaveBlocker.stop(powerSaveBlockerId);
  }

  // Close Express server
  if (expressServer) {
    expressServer.close();
  }
  syncRelay?.stop();
});

/**
 * Handle window close
 */
app.on('window-all-closed', () => {
  // On macOS, keep app running in dock
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

/**
 * Handle SIGTERM/SIGINT for clean systemd shutdown
 */
process.on('SIGTERM', () => {
  console.log('[App] Received SIGTERM, shutting down');
  if (expressServer) expressServer.close();
  app.quit();
});

process.on('SIGINT', () => {
  console.log('[App] Received SIGINT, shutting down');
  if (expressServer) expressServer.close();
  app.quit();
});

/**
 * Handle unhandled errors gracefully
 */
process.on('uncaughtException', (error) => {
  console.error('[App] Uncaught exception:', error);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('[App] Unhandled rejection at:', promise, 'reason:', reason);
});