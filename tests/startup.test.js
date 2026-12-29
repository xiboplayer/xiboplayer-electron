// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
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

  it('starts without the CMS address when it is not a web address', async () => {
    for (const cmsUrl of ['cms.example.com', 'cms.example.com:8080']) {
      const run = await runMain({
        config: { cmsUrl, cmsKey: 'k', displayName: 'd' },
        before: ({ dir }) => {
          fs.mkdirSync(`${dir}/data/xiboplayer/electron/Local Storage`, { recursive: true });
        },
        steps: async ({ started, until, player }) => {
          await started();
          let page;
          await until(() => { fetch(`${player}/player/`).then((r) => r.text()).then((t) => { page = t; }, () => {}); return page; });
          return { page, identityKept: require('fs').existsSync(`${process.env.XDG_DATA_HOME}/xiboplayer/electron/Local Storage`) };
        },
      });
      expect(run.loads).toHaveLength(1);
      expect(run.result.page).toContain('"cmsUrl":""');
      expect(run.result.identityKept).toBe(true);
      expect(JSON.parse(run.configFile).cmsUrl).toBe(cmsUrl);
    }
  });

  it('exits with an error when a start-up step fails', async () => {
    const run = await runMain({ config: { cmsUrl: 'https://cms.invalid', serverPort: 'x' }, args: ['--port=99999'] });
    expect(run.exit).toBe(1);
  });

  it('exits with an error when nothing appears on the screen in time', async () => {
    const run = await runMain({
      speed: 100,
      steps: async ({ started, wait }) => {
        const { webContents } = await started();
        webContents.emit('did-fail-load', {}, -102, 'ERR', 'http://x/', true);
        webContents.emit('did-finish-load'); // the browser's error page
        await wait(2000);
      },
    });
    expect(run.exit).toBe(1);
    expect(run.output).toContain('nothing on the screen after 60 s');
  });

  it('shows a loaded page even if the window never reports ready', async () => {
    const run = await runMain({
      speed: 100,
      steps: async ({ started, wait }) => {
        (await started()).webContents.emit('did-finish-load');
        await wait(1500);
      },
    });
    expect(run.exit).toBeNull();
    expect(run.shown).toBe(1);
  });

  it('keeps running once the window has been shown', async () => {
    const run = await runMain({
      speed: 100,
      steps: async ({ started, wait }) => { (await started()).emit('ready-to-show'); await wait(1500); },
    });
    expect(run.exit).toBeNull();
    expect(run.shown).toBe(1);
  });
});
