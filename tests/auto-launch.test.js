// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>
import { describe, it, expect } from 'vitest';
import { runMain } from './helpers/run-main.js';

const config = { cmsUrl: 'https://cms.invalid', cmsKey: 'k', displayName: 'd' };
const services = ['xiboplayer-electron.service', 'xiboplayer.service'];

describe('start at login', () => {
  const steps = async ({ started, calls, until }) => { await started(); await until(() => calls.autoLaunch !== null); };

  it('uses a login entry when asked to', async () => {
    const run = await runMain({ config: { ...config, autoLaunch: true }, steps });
    expect(run.autoLaunch).toBe(true);
  });

  it.each(services)('removes the login entry when %s is enabled', async (service) => {
    const run = await runMain({ config: { ...config, autoLaunch: true }, service, steps });
    expect(run.autoLaunch).toBe(false);
  });

  const tick = async ({ started, trayItem, arg }) => {
    await started();
    const item = trayItem('Auto-start on Boot');
    item.checked = arg;
    await item.click(item);
    return item.checked;
  };

  it('can be switched on and off in the tray', async () => {
    const on = await runMain({ config, steps: tick, arg: true });
    expect([on.result, on.autoLaunch, JSON.parse(on.configFile).autoLaunch]).toEqual([true, true, true]);
    const off = await runMain({ config: { ...config, autoLaunch: true }, steps: tick, arg: false });
    expect([off.result, off.autoLaunch, JSON.parse(off.configFile).autoLaunch]).toEqual([false, false, false]);
  });

  it('cannot be switched on in the tray when the service is enabled', async () => {
    const run = await runMain({ config, service: services[0], steps: tick, arg: true });
    expect([run.result, run.autoLaunch, JSON.parse(run.configFile).autoLaunch]).toEqual([false, false, false]);
  });
});
