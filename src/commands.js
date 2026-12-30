// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>

/** Xibo command types for other kinds of player */
const OTHER_TYPES = /^(rs232|http|intent|tpv_led)\|/i;

/**
 * Read a command as the CMS sends it: "shell|command line" or just "command line".
 * Any other "|" belongs to the command line.
 *
 * @param {string} commandString
 * @returns {{ cmd: string } | { reason: string }}
 */
function parseCommand(commandString) {
  if (!commandString) return { reason: 'Empty command' };
  const other = commandString.match(OTHER_TYPES);
  if (other) return { reason: `Command type ${other[1]} is not supported` };
  const cmd = commandString.replace(/^shell\|/i, '').trim();
  return cmd ? { cmd } : { reason: 'Empty command after prefix strip' };
}

module.exports = { parseCommand };
