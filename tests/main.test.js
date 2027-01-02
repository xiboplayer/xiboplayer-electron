// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <linuxnow@gmail.com>
import { describe, it, expect } from 'vitest';
import { runMain } from './helpers/run-main.js';

describe('command line', () => {
  it('overrides the settings for this run only', async () => {
    const run = await runMain({
      args: ['--cms-url=https://other.example/?a=b', '--cms-key=other=key', '--display-name=Lobby'],
      steps: async ({ started, player }) => {
        await started();
        return fetch(`${player}/player/`).then((r) => r.text());
      },
    });
    expect(run.result).toContain('"cmsUrl":"https://other.example/?a=b"');
    expect(run.result).toContain('"cmsKey":"other=key"');
    expect(run.result).toContain('"displayName":"Lobby"');
    expect(JSON.parse(run.configFile).cmsUrl).toBe('https://cms.invalid');
  });
});

describe('settings sent by the page', () => {
  it('saves the known ones and nothing else', async () => {
    const run = await runMain({
      steps: async ({ started, ipc, fromPlayer }) => {
        await started();
        await ipc['set-config'](fromPlayer, JSON.parse(`{
          "cmsUrl": "https://new.example", "displayName": "n", "apiClientId": "i",
          "allowShellCommands": true, "listenAddress": "0.0.0.0", "hardwareKey": "h", "__proto__": { "x": 1 }
        }`));
        return (await ipc['execute-shell-command'](fromPlayer, { commandString: 'true' })).success;
      },
    });
    expect(run.result).toBe(false);
    expect(JSON.parse(run.configFile)).toEqual({
      cmsUrl: 'https://new.example', cmsKey: 'k', displayName: 'n', apiClientId: 'i',
    });
  });
});

describe('responses from other servers', () => {
  it('get one set of CORS headers, and failed preflights pass', async () => {
    const run = await runMain({
      steps: async ({ started, player }) => {
        const { handlers } = await started();
        const answer = (details) => new Promise((resolve) => { handlers.headers(details, resolve); });
        return {
          get: await answer({ method: 'GET', statusCode: 404, responseHeaders: { 'access-control-allow-origin': ['https://a.example'], etag: ['x'] } }),
          preflight: await answer({ method: 'OPTIONS', statusCode: 405 }),
          own: await answer({ method: 'GET', statusCode: 200, url: `${player}/player/`, responseHeaders: { etag: ['x'] } }),
        };
      },
    });
    const { get, preflight, own } = run.result;
    expect(get.statusLine).toBeUndefined();
    expect(get.responseHeaders).toMatchObject({ 'Access-Control-Allow-Origin': ['*'], etag: ['x'] });
    expect(get.responseHeaders).not.toHaveProperty('access-control-allow-origin');
    expect(get.responseHeaders['Access-Control-Allow-Headers'][0]).toMatch(/SOAPAction.*Authorization/);
    expect(preflight.statusLine).toBe('HTTP/1.1 200 OK');
    expect(own).toEqual({}); // the player's own server is left as it answers
  });
});

describe('memory tuning', () => {
  it.each([
    [0.5, 4, 128, 1],
    [1, 4, 128, 1],
    [2, 4, 192, 2],
    [4, 8, 256, 2],
    [8, 2, 512, 2],
    [16, 8, 768, 4],
  ])('%s GB, %s CPUs: %s MB heap, %s raster threads', async (ramGB, cpus, heap, threads) => {
    const { switches } = await runMain({ machine: { ramGB, cpus } });
    expect(switches['js-flags']).toBe(`--max-old-space-size=${heap}`);
    expect(switches['num-raster-threads']).toBe(String(threads));
  });
});

describe('graphics card', () => {
  const INTEL = { vendor: '0x8086' };
  const NVIDIA = { vendor: '0x10de' };
  const VIRTIO = { vendor: '0x1af4' };

  it('draws with the card that has the display', async () => {
    const { switches } = await runMain({ gpus: [{ ...NVIDIA, display: false }, INTEL] });
    expect(switches['render-node-override']).toBe('/dev/dri/renderD129');
    expect(switches['enable-gpu-rasterization']).toBe(true);
    expect(switches).not.toHaveProperty('disable-gpu');
  });

  it.each([
    ['the command line', { args: ['--gpu=intel'] }],
    ['the environment', { env: { XIBO_GPU: 'intel' } }],
    ['config.json', { config: { cmsUrl: 'https://cms.invalid', cmsKey: 'k', displayName: 'd', gpu: 'intel' } }],
  ])('takes the card named in %s', async (_, options) => {
    const { switches } = await runMain({ gpus: [NVIDIA, INTEL], ...options });
    expect(switches['render-node-override']).toBe('/dev/dri/renderD129');
  });

  it.each([['0x1af4'], ['0x1234'], ['0x15ad']])('draws in software in a virtual machine (%s)', async (vendor) => {
    const { switches } = await runMain({ gpus: [{ vendor }] });
    expect(switches).toMatchObject({ 'disable-gpu': true, 'disable-gpu-compositing': true, 'disable-gpu-rasterization': true });
    expect(switches).not.toHaveProperty('render-node-override');
    expect(switches).not.toHaveProperty('enable-gpu-rasterization');
  });

  it('uses the card of a virtual machine when it is forced', async () => {
    const { switches } = await runMain({ gpus: [VIRTIO], env: { XIBOPLAYER_FORCE_GPU: '1' } });
    expect(switches['render-node-override']).toBe('/dev/dri/renderD128');
    expect(switches).not.toHaveProperty('disable-gpu');
  });
});
