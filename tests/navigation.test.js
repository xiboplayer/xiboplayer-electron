// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>
import { describe, it, expect } from 'vitest';
import { isPlayerServer, isPlayerUrl, isWebUrl, mayRelaxCertificate } from '../src/navigation.js';
import { runMain } from './helpers/run-main.js';

describe('addresses', () => {
  it.each([
    ['http://localhost:8765/player/setup.html', true],
    ['http://localhost:8765@other.example/', false],
    ['http://localhost:87650/', false],
    ['http://localhost.other.example:8765/', false],
    ['https://localhost:8765/', false],
    ['about:blank', false],
    ['', false],
    [undefined, false],
  ])('%s is the player: %s', (url, expected) => {
    expect(isPlayerUrl(url, 8765)).toBe(expected);
  });

  it.each([
    ['http://localhost:8765/config', true],
    ['http://127.0.0.1:8765/config', true],
    ['http://[::1]:8765/config', true],
    ['http://0.0.0.0:8765/config', true],
    ['http://localhost:8080/', false], // a CMS on the same machine
    ['https://cms.example:8765/', false],
    ['http://cms.example:8765/', false],
    [undefined, false],
  ])('%s is the player server: %s', (url, expected) => {
    expect(isPlayerServer(url, 8765)).toBe(expected);
  });

  it('knows the player on the default web port', () => {
    expect(isPlayerUrl('http://localhost/player/', 80)).toBe(true);
  });

  it.each([['https://a.example/', true], ['http://a.example/', true], ['file:///etc/hosts', false], ['mailto:a@b.example', false], ['x', false]])(
    '%s is a web address: %s', (url, expected) => { expect(isWebUrl(url)).toBe(expected); });

  it.each([
    ['https://stream.example/a.m3u8', 'https://cms.example/', true],
    ['https://cms.example/file', 'https://cms.example/', false],
    ['https://cms.example:8443/a.m3u8', 'https://cms.example/', false],
    ['https://localhost/a', 'https://cms.example/', false],
    ['https://127.0.0.1/a', 'https://cms.example/', false],
    ['https://stream.example/a.m3u8', '', false],
  ])('invalid certificate of %s with CMS "%s" accepted: %s', (url, cms, expected) => {
    expect(mayRelaxCertificate(url, cms)).toBe(expected);
  });
});

describe('the window', () => {
  it('stays on the player', async () => {
    const run = await runMain({
      steps: async ({ started, player }) => {
        const { webContents } = await started();
        const blocked = (name, url, isMainFrame) => {
          let prevented = false;
          webContents.emit(name, { url, isMainFrame, preventDefault: () => { prevented = true; } }, url);
          return prevented;
        };
        const foreign = `${player}@other.example/`;
        return [
          blocked('will-navigate', `${player}/player/setup.html`, true),
          blocked('will-navigate', foreign, true),
          blocked('will-redirect', foreign, true),
          blocked('will-redirect', foreign, false), // inside a web page widget
        ];
      },
    });
    expect(run.result).toEqual([false, true, true, false]);
  });

  const openLinks = async ({ started }) => {
    const { handlers } = await started();
    return ['https://a.example/', 'file:///etc/hosts'].map((url) => handlers.open({ url }).action);
  };

  it('opens no other program over a kiosk', async () => {
    const run = await runMain({ steps: openLinks });
    expect(run.result).toEqual(['deny', 'deny']);
    expect(run.openExternal).toEqual([]);
  });

  it('gives only web links to the browser outside kiosk mode', async () => {
    const run = await runMain({ args: ['--no-kiosk'], steps: openLinks });
    expect(run.result).toEqual(['deny', 'deny']);
    expect(run.openExternal).toEqual(['https://a.example/']);
  });

  it('gives camera, location and screen capture to the player only', async () => {
    const run = await runMain({
      steps: async ({ started, player }) => {
        const { handlers } = await started();
        const ask = (permission, requestingUrl) => {
          let answer;
          handlers.permission({}, permission, (a) => { answer = a; }, { requestingUrl });
          return answer;
        };
        return ['media', 'geolocation', 'display-capture', 'fullscreen', 'usb'].map((p) => [ask(p, `${player}/player/`), ask(p, 'https://a.example/')]);
      },
    });
    expect(run.result).toEqual([[true, false], [true, false], [true, false], [true, true], [false, false]]);
  });

  it('checks certificates against the CMS set up in this run', async () => {
    const run = await runMain({
      config: { cmsUrl: '', relaxSslCerts: true },
      steps: async ({ app, started, ipc, fromPlayer }) => {
        await started();
        const accepted = (url) => {
          let answer;
          app.emit('certificate-error', { preventDefault() {} }, {}, url, 'ERR', {}, (a) => { answer = a; });
          return answer;
        };
        const before = accepted('https://cms.example/');
        await ipc['set-config'](fromPlayer, { cmsUrl: 'https://cms.example' });
        return [before, accepted('https://cms.example/'), accepted('https://stream.example/')];
      },
    });
    expect(run.result).toEqual([false, false, true]);
  });

  it('refuses every invalid certificate unless relaxSslCerts is true', async () => {
    for (const [relaxSslCerts, handlers] of [[undefined, 0], [false, 0], [true, 1]]) {
      const run = await runMain({
        config: { cmsUrl: 'https://cms.example', relaxSslCerts },
        steps: async ({ app, started }) => {
          await started();
          return app.listenerCount('certificate-error');
        },
      });
      expect(run.result).toBe(handlers);
    }
  });

  it('answers only the player page, also after the port setting changed', async () => {
    const run = await runMain({
      steps: async ({ started, ipc, fromPlayer }) => {
        await started();
        const others = [{ senderFrame: { url: 'https://a.example/' } }, { senderFrame: null }];
        const refused = await Promise.all(others.map((e) => ipc['set-config'](e, { displayName: 'changed' })));
        await ipc['set-config'](fromPlayer, { serverPort: 9999 });
        return [...refused, await ipc['get-version'](fromPlayer) !== null];
      },
    });
    expect(run.result).toEqual([null, null, true]);
    expect(JSON.parse(run.configFile).displayName).toBe('d');
  });
});
