// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>
import { describe, it, expect } from 'vitest';
import { parseCommand } from '../src/commands.js';
import { runMain } from './helpers/run-main.js';

describe('parseCommand', () => {
  it.each([
    ['shell|reboot', 'reboot'],
    ['reboot', 'reboot'],
    ['shell|ps aux | grep x', 'ps aux | grep x'],
    ['ps aux | grep x', 'ps aux | grep x'],
    ['false || echo recovered', 'false || echo recovered'],
  ])('%s', (commandString, cmd) => {
    expect(parseCommand(commandString)).toEqual({ cmd });
  });

  it.each(['rs232|COM1,9600|on', 'http|https://a.example|text/plain|x', 'intent|activity|x', 'tpv_led|red', '', 'shell|', undefined])(
    'does not run %s', (commandString) => {
      expect(parseCommand(commandString).cmd).toBeUndefined();
      expect(parseCommand(commandString).reason).toBeTruthy();
    });
});

describe('execute-shell-command', () => {
  const steps = async ({ started, ipc, fromPlayer }) => {
    await started();
    return Promise.all(['echo hello | tr a-z A-Z', 'shell|false || echo recovered', 'rs232|COM1|x']
      .map((commandString) => ipc['execute-shell-command'](fromPlayer, { commandString })));
  };
  const config = { cmsUrl: 'https://cms.invalid', cmsKey: 'k', displayName: 'd' };

  it('runs whole command lines', async () => {
    const run = await runMain({ config: { ...config, allowShellCommands: true }, steps });
    expect(run.result.map((r) => r.stdout ?? r.reason)).toEqual(['HELLO', 'recovered', 'Command type rs232 is not supported']);
  });

  it('runs nothing unless allowed', async () => {
    const run = await runMain({ config, steps });
    expect(run.result.map((r) => r.reason)).toEqual(Array(3).fill('Shell commands disabled'));
  });
});
