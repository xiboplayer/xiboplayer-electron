// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>
import { describe, it, expect } from 'vitest';
import { runMain } from './helpers/run-main.js';

describe('the page', () => {
  it('hides the mouse pointer again after a reload', async () => {
    const run = await runMain({
      speed: 100,
      steps: async ({ started, calls, wait }) => {
        const window = await started();
        const hidden = () => calls.js.filter((code) => code.includes('classList.add("cursor-hidden")')).length;
        window.emit('ready-to-show');
        await wait(100);
        const first = hidden();
        window.webContents.emit('did-finish-load');
        await wait(100);
        return [first, hidden()];
      },
    });
    expect(run.result).toEqual([1, 2]);
  });

  it('has its warnings and errors in the log', async () => {
    const run = await runMain({
      steps: async ({ started }) => {
        const { webContents } = await started();
        for (const level of ['info', 'warning', 'error']) webContents.emit('console-message', { level, message: `an ${level}` });
      },
    });
    expect(run.output).toContain('[Renderer WARN] an warning');
    expect(run.output).toContain('[Renderer ERROR] an error');
    expect(run.output).not.toContain('an info');
  });
});

describe('screenshots', () => {
  const steps = async ({ started, ipc, fromPlayer }) => { await started(); return ipc['capture-screenshot'](fromPlayer); };

  it('are JPEG pictures in base64', async () => {
    const run = await runMain({ steps });
    expect(Buffer.from(run.result, 'base64').toString()).toBe('jpeg');
  });

  it('are given up after 10 s', async () => {
    const run = await runMain({ steps, captureHangs: true, speed: 100 });
    expect(run.result).toBeNull();
    expect(run.output).toContain('no picture after 10 s');
  });
});
