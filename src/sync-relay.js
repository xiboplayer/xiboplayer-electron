// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>
const http = require('http');

/**
 * Port on which a sync lead needs a relay of its own, or null when it needs
 * none: not a lead, or the group uses the port of the player's local server.
 */
function relayPort(sync, serverPort) {
  const port = Number(sync?.syncPublisherPort);
  if (!sync?.isLead || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return port === Number(serverPort) ? null : port;
}

/**
 * The relay through which the screens of a sync group talk to their lead. It
 * listens on the network, so it is a server of its own that does nothing else.
 *
 * @param {(server: http.Server, options: { secret: string }) => import('ws').WebSocketServer} attachSyncRelay
 */
function createSyncRelay(attachSyncRelay) {
  let running = null; // { port, secret, server, wss }

  function stop() {
    if (!running) return;
    const { port, server, wss } = running;
    running = null;
    for (const client of wss.clients) client.terminate();
    wss.close();
    server.close();
    console.log(`[Sync] Relay on port ${port} stopped`);
  }

  /** Make the relay match the settings; null as port stops it */
  async function apply(port, secret) {
    if (running && running.port === port && running.secret === secret) return;
    stop();
    if (port === null) return;
    if (!secret) {
      console.warn('[Sync] Relay not started: without a CMS key it would accept anybody');
      return;
    }
    const server = http.createServer((_req, res) => res.writeHead(404).end());
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '0.0.0.0', resolve);
      });
    } catch (err) {
      // The player itself works without it; the next sync settings try again
      console.error(`[Sync] Relay not started on port ${port}:`, err.message);
      return;
    }
    server.on('error', (err) => console.error('[Sync] Relay error:', err.message));
    running = { port, secret, server, wss: attachSyncRelay(server, { secret }) };
    console.log(`[Sync] Relay listening on port ${port}`);
  }

  // One change at a time
  let last = Promise.resolve();
  return {
    apply: (port, secret) => (last = last.then(() => apply(port, secret))),
    stop,
  };
}

module.exports = { createSyncRelay, relayPort };
