// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>

function parse(url) {
  try { return new URL(url); } catch (_) { return null; }
}

/** Is this address served by the player's own local server? */
function isPlayerUrl(url, serverPort) {
  const origin = parse(url)?.origin;
  return origin !== undefined && origin === parse(`http://localhost:${serverPort}`)?.origin;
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
  return target.host !== cms.host;
}

module.exports = { isPlayerUrl, isWebUrl, mayRelaxCertificate };
