// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>
import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import { runMain } from './helpers/run-main.js';

const lockedBy = (owner) => ({ configDir }) => fs.symlinkSync(owner, `${configDir}/SingletonLock`);

describe('two copies', () => {
  it('exits with an error, and without a dialog, when the port is taken', async () => {
    const other = net.createServer();
    await new Promise((resolve) => { other.listen(0, 'localhost', resolve); });
    try {
      const run = await runMain({ port: other.address().port });
      expect(run.exit).toBe(1);
      expect(run.dialogs).toEqual([]);
      expect(run.output).toContain('already in use');
      expect(run.loads).toEqual([]);

      const dev = await runMain({ port: other.address().port, args: ['--dev'] });
      expect(dev.exit).toBe(1);
      expect(dev.dialogs).toEqual(['Port in use']);
    } finally {
      other.close();
    }
  });

  it('gives way to a running copy without touching its data', async () => {
    const run = await runMain({
      lock: false,
      config: { cmsUrl: '' },
      before: (d) => {
        lockedBy(`${os.hostname()}-${process.pid}`)(d);
        fs.mkdirSync(`${d.dir}/data/xiboplayer/electron/IndexedDB`, { recursive: true });
      },
      steps: async ({ wait }) => { await wait(200); },
    });
    expect(run.exit).toBe(1);
    expect(run.output).toContain('already running');
    expect(run.output).not.toContain('cleared stale session data');
  });

  it('waits for the end of the running copy when systemd started it', async () => {
    const other = spawn('sleep', ['60']);
    const options = {
      lock: false, bySystemd: true, speed: 100,
      before: lockedBy(`${os.hostname()}-${other.pid}`),
      steps: async ({ wait }) => { await wait(1500); },
    };
    const during = await runMain(options);
    expect(during.exit).toBeNull();
    expect(during.loads).toEqual([]);

    setTimeout(() => other.kill(), 500);
    const after = await runMain(options);
    expect(after.exit).toBe(1); // systemd starts the player again, now with the lock free
  });

  it('starts despite a lock left behind by a process that is gone', async () => {
    const run = await runMain({ lock: false, before: lockedBy(`${os.hostname()}-4194305`) });
    expect(run.exit).toBeNull();
    expect(run.loads).toHaveLength(1);
  });

  it('starts despite a lock left behind under another host name', async () => {
    const run = await runMain({ lock: false, before: lockedBy(`another-host-${process.pid}`) });
    expect(run.exit).toBeNull();
    expect(run.loads).toHaveLength(1);
  });

  it('shows the running copy when a second one is started', async () => {
    const run = await runMain({
      steps: async ({ app, started }) => { await started(); app.emit('second-instance'); },
    });
    expect(run.shown).toBe(1);
  });
});
