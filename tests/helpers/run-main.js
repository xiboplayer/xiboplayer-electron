// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>
/**
 * Runs the real src/main.js in a child process with a fake `electron` module
 * and throw-away config and data folders.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const child = fileURLToPath(new URL('./fake-electron.cjs', import.meta.url));

/** A TCP port that is free right now */
export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

/** Lays out graphics cards as the kernel does under /sys/class/drm */
function fakeCards(dir, gpus) {
  const drmDir = path.join(dir, 'drm');
  fs.mkdirSync(drmDir);
  gpus.forEach(({ vendor, display = true }, i) => {
    const device = path.join(dir, `gpu${i}`);
    fs.mkdirSync(device);
    fs.writeFileSync(path.join(device, 'vendor'), `${vendor}\n`);
    fs.writeFileSync(path.join(device, 'device'), '0x0001\n');
    for (const name of [`card${i}`, `renderD${128 + i}`]) {
      fs.mkdirSync(path.join(drmDir, name));
      fs.symlinkSync(device, path.join(drmDir, name, 'device'));
    }
    if (display) fs.mkdirSync(path.join(drmDir, `card${i}-HDMI-A-1`));
  });
  return drmDir;
}

/**
 * @param {Object} o
 * @param {Object|string} [o.config] - config.json content (a string is written as is)
 * @param {string[]} [o.args] - extra command line arguments
 * @param {Object} [o.env] - extra environment variables
 * @param {number} [o.port] - player port
 * @param {number} [o.speed] - divide every timer delay by this
 * @param {boolean} [o.lock] - false: another copy holds the instance lock
 * @param {{ ramGB: number, cpus: number }} [o.machine] - pretend to run on this machine
 * @param {{ vendor: string, display?: boolean }[]} [o.gpus] - the graphics cards of the machine
 * @param {boolean} [o.bySystemd] - started by systemd
 * @param {string} [o.service] - systemd user service that is enabled
 * @param {boolean} [o.captureHangs] - screenshots never return
 * @param {Function} [o.steps] - async function run in the child once main.js is loaded.
 *   It is sent as text, so it can use only its argument (pass data in `arg`).
 * @param {Function} [o.before] - called with the folders before the start
 * @returns {Promise<Object>} the recorded calls, exit code, output, config.json and
 *   whether the stored identity of the display is still there
 */
export async function runMain(o = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xiboplayer-main-'));
  try {
    const port = o.port || await freePort();
    const pwa = path.join(dir, 'pwa');
    fs.mkdirSync(pwa);
    fs.writeFileSync(path.join(pwa, 'index.html'), '<html><head></head><body>player</body></html>');
    // A stand-in for systemctl: the outcome must not depend on this machine
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'systemctl'), `#!/bin/sh\n[ "$*" = "--user is-enabled ${o.service}" ]\n`, { mode: 0o755 });
    const configDir = path.join(dir, 'config/xiboplayer/electron');
    const configFile = path.join(configDir, 'config.json');
    fs.mkdirSync(configDir, { recursive: true });
    // Where the page keeps the identity of the display
    const profile = path.join(dir, 'data/xiboplayer/electron/IndexedDB');
    fs.mkdirSync(profile, { recursive: true });
    const config = o.config ?? { cmsUrl: 'https://cms.invalid', cmsKey: 'k', displayName: 'd' };
    fs.writeFileSync(configFile, typeof config === 'string' ? config : JSON.stringify(config), { mode: 0o644 });
    o.before?.({ dir, configDir, configFile });

    const proc = spawn(process.execPath, [child], {
      env: {
        PATH: `${bin}:${process.env.PATH}`, HOME: dir,
        XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_DATA_HOME: path.join(dir, 'data'),
        ...o.env,
        RUN_MAIN_OPTIONS: JSON.stringify({
          args: [...(o.args || []), `--pwa-path=${pwa}`, `--port=${port}`],
          port, speed: o.speed, lock: o.lock, captureHangs: o.captureHangs, machine: o.machine, drmDir: o.gpus && fakeCards(dir, o.gpus), bySystemd: o.bySystemd, arg: o.arg,
          steps: String(o.steps || (async ({ started }) => { await started(); })),
        }),
      },
    });
    let output = '';
    proc.stdout.on('data', (d) => { output += d; });
    proc.stderr.on('data', (d) => { output += d; });
    const killer = setTimeout(() => proc.kill('SIGKILL'), 15000);
    await new Promise((resolve) => { proc.on('close', resolve); });
    clearTimeout(killer);

    const report = output.match(/RESULT:(.*)/);
    if (!report) throw new Error(`main.js did not report back:\n${output}`);
    if (output.includes('STEPS FAILED')) throw new Error(output);
    return {
      ...JSON.parse(report[1]),
      port,
      output: output.replace(/\nRESULT:.*\n/, ''),
      configFile: read(configFile),
      configBackup: read(`${configFile}.bak`),
      configMode: fs.existsSync(configFile) ? fs.statSync(configFile).mode & 0o777 : null,
      profileKept: fs.existsSync(profile),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
