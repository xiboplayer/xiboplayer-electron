// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>
import { describe, it, expect } from 'vitest';
import { runMain } from './helpers/run-main.js';

describe('page watch', () => {
  it('loads the player again, ever more slowly, when the page fails to load', async () => {
    const run = await runMain({
      speed: 100,
      steps: async ({ started, calls, wait }) => {
        const { webContents } = await started();
        const fail = (code, isMainFrame) => webContents.emit('did-fail-load', {}, code, 'ERR', 'http://x/', isMainFrame);
        fail(-3, true);
        fail(-102, false);
        await wait(100);
        const ignored = calls.loads.length;
        fail(-102, true);
        await wait(100);
        webContents.emit('did-finish-load'); // the error page
        fail(-102, true);
        webContents.emit('did-finish-load');
        await wait(100);
        webContents.emit('did-finish-load'); // the player
        fail(-102, true);
        return ignored;
      },
    });
    expect(run.result).toBe(1);
    expect(run.loads).toEqual(Array(3).fill(`http://localhost:${run.port}/player/`));
    expect(run.output.match(/next try in \d+ s/g)).toEqual(['next try in 1 s', 'next try in 2 s', 'next try in 1 s']);
  });

  it('reloads a crashed page, and restarts the player when it keeps crashing', async () => {
    const run = await runMain({
      speed: 100,
      steps: async ({ started, calls, wait }) => {
        const { webContents } = await started();
        for (let i = 1; i <= 6; i++) {
          calls.result = i;
          webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
          await wait(60);
        }
      },
    });
    expect(run.reloads).toBe(5);
    expect(run.result).toBe(6);
    expect(run.exit).toBe(1);
    expect(run.relaunches).toBe(1);
  });

  it('restarts the player when the GPU process keeps crashing', async () => {
    const run = await runMain({
      steps: async ({ app, started, calls }) => {
        await started();
        for (let i = 1; i <= 6; i++) {
          calls.result = i;
          app.emit('child-process-gone', {}, { type: 'Utility', reason: 'crashed' });
          app.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed' });
        }
      },
    });
    expect(run.result).toBe(6);
    expect(run.exit).toBe(1);
  });

  it('replaces a page that stops giving signs of life', async () => {
    const run = await runMain({
      speed: 200,
      steps: async ({ started, calls, ipc, fromPlayer, wait }) => {
        (await started()).emit('ready-to-show');
        ipc.heartbeat(fromPlayer);
        for (let i = 0; i < 20; i++) { await wait(50); ipc.heartbeat(fromPlayer); }
        const whileAlive = calls.killed;
        await wait(950);
        calls.result = { whileAlive, afterSilence: calls.killed, reloads: calls.reloads };
        await wait(1500);
      },
    });
    expect(run.result).toEqual({ whileAlive: 0, afterSilence: 1, reloads: 1 });
    expect(run.exit).toBe(1); // still silent after the reload
  });

  it('does not take a breakpoint for a hang', async () => {
    const run = await runMain({
      speed: 200,
      args: ['--dev'],
      steps: async ({ started, ipc, fromPlayer, wait }) => {
        (await started()).emit('ready-to-show');
        ipc.heartbeat(fromPlayer);
        await wait(1000);
      },
    });
    expect(run.killed).toBe(0);
  });
});
