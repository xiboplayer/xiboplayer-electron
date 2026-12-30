// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { runMain } from './helpers/run-main.js';

const config = { cmsUrl: 'https://cms.invalid', cmsKey: 'k', displayName: 'd' };
const text = JSON.stringify(config, null, 2);
const withBackup = ({ configFile }) => fs.writeFileSync(`${configFile}.bak`, text);
const cuts = [0, 1, 20, text.length - 1];

describe('config.json', () => {
  it.each(cuts)('cut at %i characters is restored from the backup', async (length) => {
    const run = await runMain({ config: text.slice(0, length), before: withBackup });
    expect(run.profileKept).toBe(true);
    expect(run.configFile).toBe(text);
    expect(run.configMode).toBe(0o600);
    expect(run.loads).toHaveLength(1);
    expect(run.output).toContain('cmsUrl=https://cms.invalid');
  });

  it.each(cuts)('cut at %i characters without a backup ends the start, nothing is cleared', async (length) => {
    const run = await runMain({ config: text.slice(0, length), steps: async ({ wait }) => { await wait(100); } });
    expect(run.exit).toBe(1);
    expect(run.output).toContain('Not starting');
    expect(run.profileKept).toBe(true);
    expect(run.configFile).toBe(text.slice(0, length));
  });

  it('is not trusted when the backup is damaged too, or holds no settings', async () => {
    for (const backup of [text.slice(0, 20), 'null', '[]']) {
      const run = await runMain({ config: 'null', before: ({ configFile }) => fs.writeFileSync(`${configFile}.bak`, backup) });
      expect(run.exit).toBe(1);
      expect(run.profileKept).toBe(true);
    }
  });

  it('restored without a CMS address clears nothing', async () => {
    const run = await runMain({ config: '', before: ({ configFile }) => fs.writeFileSync(`${configFile}.bak`, '{"cmsUrl":""}') });
    expect(run.loads).toHaveLength(1);
    expect(run.profileKept).toBe(true);
  });

  it('that is good but has no CMS address clears the stored data', async () => {
    const run = await runMain({ config: { cmsUrl: '' } });
    expect(run.profileKept).toBe(false);
  });

  it('that was deleted is a reset: the backup is not used', async () => {
    const run = await runMain({ before: (d) => { withBackup(d); fs.rmSync(d.configFile); } });
    expect(run.loads).toHaveLength(1);
    expect(run.profileKept).toBe(false);
    expect(run.output).not.toContain('cms.invalid');
  });

  it('gets a backup at start and with every change', async () => {
    const start = await runMain({ config: text });
    expect(start.configBackup).toBe(text);

    const change = await runMain({
      steps: async ({ started, ipc, fromPlayer }) => { await started(); await ipc['set-config'](fromPlayer, { displayName: 'new' }); },
    });
    expect(JSON.parse(change.configFile)).toEqual({ ...config, displayName: 'new' });
    expect(change.configBackup).toBe(change.configFile);
  });

  it('damaged or deleted while the player runs', async () => {
    const steps = async ({ started, ipc, fromPlayer, arg }) => {
      await started();
      const file = `${process.env.XDG_CONFIG_HOME}/xiboplayer/electron/config.json`;
      for (const f of [file, `${file}.bak`]) arg.damage ? require('fs').writeFileSync(f, '{') : require('fs').rmSync(f);
      await ipc['set-config'](fromPlayer, { displayName: 'new' });
    };
    const damaged = await runMain({ steps, arg: { damage: true } });
    expect(JSON.parse(damaged.configFile)).toEqual({ ...config, displayName: 'new' });
    const deleted = await runMain({ steps, arg: { damage: false } });
    expect(JSON.parse(deleted.configFile)).toEqual({ displayName: 'new' });
  });
});
