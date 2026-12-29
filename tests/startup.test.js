// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>
import { describe, it, expect } from 'vitest';
import { runMain } from './helpers/run-main.js';

describe('start-up', () => {
  it('serves the player and loads it in the window', async () => {
    const run = await runMain({
      steps: async ({ started, until, player }) => {
        await started();
        let page;
        await until(() => { fetch(`${player}/player/`).then((r) => { page = r.status; }, () => {}); return page; });
        return page;
      },
    });
    expect(run.result).toBe(200);
    expect(run.loads).toEqual([`http://localhost:${run.port}/player/`]);
  });
});
