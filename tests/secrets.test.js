// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { runMain } from './helpers/run-main.js';

/** Output of the shell itself; the shared packages log through a timestamped logger */
const shellLog = (output) => output.split('\n').filter((line) => !/^\d\d:\d\d:\d\d\.\d+ \[/.test(line)).join('\n');

describe('secrets', () => {
  it('does not log settings, commands or their output', async () => {
    const run = await runMain({
      config: { cmsUrl: 'https://cms.invalid', cmsKey: 'MARKER-key', displayName: 'd', allowShellCommands: true },
      steps: async ({ started, ipc, fromPlayer }) => {
        await started();
        await ipc['set-config'](fromPlayer, {
          apiClientSecret: 'MARKER-secret',
          sync: { isLead: false, cmsKey: 'MARKER-sync' },
        });
        const shell = (commandString) => ipc['execute-shell-command'](fromPlayer, { commandString });
        return [
          await shell('echo MARKER-output'),
          await shell('PASSWORD=MARKER-env true'),
          await shell('ls /MARKER-missing'),
        ].map((r) => r.success);
      },
    });
    expect(run.result).toEqual([true, true, false]);
    const log = shellLog(run.output);
    expect(log).toContain('Configuration updated: sync, apiClientSecret');
    expect(log).toContain('[Shell] Executing: echo');
    expect(log).toContain('[Shell] Failed: ls exit code 2');
    expect(log).not.toContain('MARKER');
  });

  it('keeps config.json closed to other users, also one written before', async () => {
    const run = await runMain();
    expect(run.configMode).toBe(0o600);

    const created = await runMain({
      before: ({ configFile, configDir }) => { fs.rmSync(configFile); fs.rmSync(configDir, { recursive: true }); },
      steps: async ({ started, ipc, fromPlayer }) => {
        await started();
        await ipc['set-config'](fromPlayer, { cmsUrl: 'https://cms.invalid', cmsKey: 'k' });
      },
    });
    expect(JSON.parse(created.configFile).cmsKey).toBe('k');
    expect(created.configMode).toBe(0o600);
  });
});
