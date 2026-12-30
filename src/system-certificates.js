/**
 * The certificates that this computer trusts, for the Node.js side of the player.
 *
 * Chromium reads the trust store of the system, Node.js has a list of its own.
 * Without this, a certificate installed on the computer (the usual way to use a CMS
 * with a private certificate) would work in the page but not in the local server
 * that talks to the CMS.
 */

const { X509Certificate } = require('crypto');
const fs = require('fs');
const tls = require('tls');

/** Files where the system keeps every certificate it trusts, first found wins. */
const SYSTEM_BUNDLES = [
  '/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem', // Fedora, Rocky
  '/etc/ssl/certs/ca-certificates.crt', // Debian, Ubuntu, Arch
];

const CERTIFICATE = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

/** One certificate that cannot be read makes Node.js refuse the whole list. */
function isReadable(certificate) {
  try {
    return Boolean(new X509Certificate(certificate));
  } catch {
    return false;
  }
}

/**
 * Make Node.js trust what the system trusts, besides its own list.
 *
 * @param {string[]} [bundles] files to look for
 * @returns {string|null} the file used, or null when there is none
 */
function trustSystemCertificates(bundles = SYSTEM_BUNDLES) {
  for (const file of bundles) {
    let certificates;
    try {
      certificates = fs.readFileSync(file, 'utf8').match(CERTIFICATE);
    } catch {
      continue;
    }
    const usable = certificates?.filter(isReadable) ?? [];
    if (!usable.length) continue;
    tls.setDefaultCACertificates([
      ...new Set([...tls.getCACertificates('default'), ...usable]),
    ]);
    return file;
  }
  return null;
}

module.exports = { SYSTEM_BUNDLES, trustSystemCertificates };
