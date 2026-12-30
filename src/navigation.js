// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>

const os = require('os');

function parse(url) {
  try { return new URL(url); } catch (_) { return null; }
}

/** Is this address served by the player's own local server? */
function isPlayerUrl(url, serverPort) {
  const origin = parse(url)?.origin;
  return origin !== undefined && origin === parse(`http://localhost:${serverPort}`)?.origin;
}

/** Is this the player's own server, under any name or address of this machine? */
function isPlayerServer(url, serverPort) {
  const target = parse(url);
  if (target?.protocol !== 'http:' || (target.port || '80') !== String(serverPort)) return false;
  const host = target.hostname.replace(/^\[|\]$/g, '');
  return host === 'localhost' || host.endsWith('.localhost') || host.startsWith('127.') || host === '0.0.0.0'
    || Object.values(os.networkInterfaces()).flat().some(({ address }) => address === host);
}

/** Is this a web address (http or https)? */
function isWebUrl(url) {
  return ['http:', 'https:'].includes(parse(url)?.protocol);
}

/**
 * May an invalid certificate be accepted for this address?
 * Only for media and streams, never for the CMS or this machine. Until a CMS
 * is known any address could be the CMS, so nothing is accepted.
 */
function mayRelaxCertificate(url, cmsUrl) {
  const target = parse(url);
  const cms = parse(cmsUrl);
  if (!target || !cms) return false;
  if (target.hostname === 'localhost' || target.hostname.startsWith('127.')) return false;
  return target.hostname !== cms.hostname;
}

module.exports = { isPlayerServer, isPlayerUrl, isWebUrl, mayRelaxCertificate };
