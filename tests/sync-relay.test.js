// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>
import { describe, it, expect } from 'vitest';
import net from 'node:net';
import { relayPort } from '../src/sync-relay.js';
import { freePort, runMain } from './helpers/run-main.js';

describe('relayPort', () => {
  it.each([
    [{ isLead: true, syncPublisherPort: 9590 }, 9590],
    [{ isLead: true, syncPublisherPort: '9590' }, 9590],
    [{ isLead: false, syncPublisherPort: 9590 }, null],
    [{ isLead: true, syncPublisherPort: 8765 }, null],
    [{ isLead: true }, null],
    [undefined, null],
  ])('%o: %s', (sync, port) => {
    expect(relayPort(sync, 8765)).toBe(port);
  });
});

describe('sync lead', () => {
  const config = { cmsUrl: 'https://cms.invalid', cmsKey: 'k', displayName: 'd' };

  // Two screens join through `url`; resolves to what the second one receives, or to the refusal
  const talk = `(url, token) => new Promise((resolve) => {
    const a = new WebSocket(url), b = new WebSocket(url);
    a.onerror = () => resolve('no connection');
    a.onclose = (e) => resolve(e.reason);
    const join = (ws) => ws.send(JSON.stringify({ type: 'join', syncGroup: 'g', token }));
    b.onmessage = async (e) => { const m = JSON.parse(await new Response(e.data).text()); if (m.type === 'show') resolve('received'); };
    a.onopen = () => join(a);
    a.onmessage = (e) => { if (JSON.parse(e.data).totalDisplays === 2) a.send(JSON.stringify({ type: 'show' })); };
    b.onopen = () => join(b);
  })`;

  it('gets its relay when the CMS makes it the lead, without a restart', async () => {
    const run = await runMain({
      config,
      arg: { talk, port: await freePort() },
      steps: async ({ started, ipc, fromPlayer, wait, arg }) => {
        await started();
        const talkTo = eval(arg.talk);
        const url = `ws://127.0.0.1:${arg.port}/sync`;
        const set = async (sync) => { await ipc['set-config'](fromPlayer, { sync }); await wait(100); };
        const before = await talkTo(url, 'k');
        await set({ isLead: true, syncPublisherPort: arg.port });
        const asLead = await talkTo(url, 'k');
        const wrongKey = await talkTo(url, 'x');
        await set({ isLead: true, syncPublisherPort: arg.port });
        const page = await fetch(`http://127.0.0.1:${arg.port}/player/`).then((r) => r.status);
        await set({ isLead: false, syncPublisherPort: arg.port });
        return { before, asLead, wrongKey, page, after: await talkTo(url, 'k') };
      },
    });
    expect(run.result).toEqual({
      before: 'no connection', asLead: 'received', wrongKey: 'Invalid token', page: 404, after: 'no connection',
    });
    expect(run.output.match(/Relay listening/g)).toHaveLength(1);
  });

  it('keeps the player server off the network when the relay has its own port', async () => {
    const port = await freePort();
    const run = await runMain({ config: { ...config, sync: { isLead: true, syncPublisherPort: port } } });
    expect(run.output).toContain('Server running on http://localhost:');
    expect(run.output).toContain(`Relay listening on port ${port}`);
  });

  it('still shares one port when the settings say so', async () => {
    const port = await freePort();
    const run = await runMain({ port, config: { ...config, sync: { isLead: true, syncPublisherPort: port } } });
    expect(run.output).toContain('Server running on http://0.0.0.0:');
    expect(run.output).not.toContain('Relay listening');
  });

  it('plays on when the relay port is taken, and opens no relay without a key', async () => {
    const other = net.createServer();
    await new Promise((resolve) => { other.listen(0, '0.0.0.0', resolve); });
    const sync = { isLead: true, syncPublisherPort: other.address().port };
    const taken = await runMain({ config: { ...config, sync } });
    other.close();
    const noKey = await runMain({ config: { ...config, cmsKey: '', sync } });
    for (const run of [taken, noKey]) {
      expect(run.output).toContain('Relay not started');
      expect(run.loads).toHaveLength(1);
      expect(run.exit).toBeNull();
    }
  });
});
