// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>
/**
 * config.json on disk, safe against power cuts.
 *
 * The settings are needed before Electron is ready, so they cannot come from
 * the shared ES modules, which load asynchronously. File names and behaviour
 * are those of config-file.js in @xiboplayer/proxy: keep the two in step.
 */
const fs = require('fs');
const path = require('path');

const backupPath = (filePath) => `${filePath}.bak`;

/** Throws unless the text holds a JSON object */
function parse(text) {
  const config = JSON.parse(text);
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('not a JSON object');
  return config;
}

/** Replace a file in one step: the old content stays until the new one is on disk */
function writeAtomic(filePath, text) {
  // Follow a link, or the rename would replace the link itself
  let target = filePath;
  try { target = fs.realpathSync(filePath); } catch (_) { /* a new file */ }

  const tmpPath = `${target}.tmp`;
  try {
    fs.rmSync(tmpPath, { force: true }); // a leftover would keep its old mode
    const fd = fs.openSync(tmpPath, 'w', 0o600); // it holds the CMS key
    try {
      fs.writeFileSync(fd, text);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, target);
  } catch (err) {
    fs.rmSync(tmpPath, { force: true });
    throw err;
  }

  // Make the rename itself durable (not possible on every platform)
  try {
    const dirFd = fs.openSync(path.dirname(target), 'r');
    try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
  } catch (_) { /* the content is safe either way */ }
}

/** Write config.json and its backup, one after the other: one is always complete */
function writeConfigFile(filePath, config) {
  const text = JSON.stringify(config, null, 2);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  writeAtomic(filePath, text);
  writeAtomic(backupPath(filePath), text);
}

/** Update the backup after a good read. A failure here must not stop the player. */
function keepCopy(filePath, text) {
  const copy = backupPath(filePath);
  try {
    if (fs.existsSync(copy) && fs.readFileSync(copy, 'utf8') === text) return;
    writeAtomic(copy, text);
  } catch (err) {
    console.warn(`[Config] Could not keep a copy of ${filePath}: ${err.message}`);
  }
}

/**
 * Read config.json, restoring it from the last good copy when it is damaged.
 *
 * @param {string} filePath
 * @returns {{ config: Object|null, source: 'file'|'backup'|'missing'|'damaged' }}
 *   `missing`: no config.json, a first start or deleted on purpose.
 *   `damaged`: no good copy either. This is NOT an unconfigured player.
 */
function loadConfigFile(filePath) {
  try {
    const text = fs.readFileSync(filePath, 'utf8');
    const config = parse(text);
    keepCopy(filePath, text);
    return { config, source: 'file' };
  } catch (err) {
    if (err.code === 'ENOENT') return { config: null, source: 'missing' };
    console.error(`[Config] ${filePath} is damaged: ${err.message}`);
  }

  let text;
  let config;
  try {
    text = fs.readFileSync(backupPath(filePath), 'utf8');
    config = parse(text);
  } catch (_) {
    return { config: null, source: 'damaged' };
  }
  try {
    writeAtomic(filePath, text);
    console.warn(`[Config] Restored ${filePath} from its last good copy`);
  } catch (err) {
    console.error(`[Config] Using the last good copy; could not restore the file: ${err.message}`);
  }
  return { config, source: 'backup' };
}

module.exports = { loadConfigFile, writeConfigFile };
