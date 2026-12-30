// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { trustSystemCertificates } from '../src/system-certificates.js';

/** Node.js writes the line ends of a certificate in its own way when it gives it back. */
const contents = (certificates) => certificates.map((text) => text.replace(/\s/g, ''));

describe('certificates of the system', () => {
  const own = tls.getCACertificates('default');
  let dir;
  let server;
  let url;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'certificates-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
      '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
    server = https.createServer({
      key: fs.readFileSync(path.join(dir, 'key.pem')),
      cert: fs.readFileSync(path.join(dir, 'cert.pem')),
    }, (req, res) => res.end('ok'));
    await new Promise((resolve) => { server.listen(0, 'localhost', resolve); });
    url = `https://localhost:${server.address().port}/`;
  });

  afterAll(() => {
    tls.setDefaultCACertificates(own);
    server?.closeAllConnections();
    server?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('changes nothing when there is no usable file', async () => {
    const notCertificates = path.join(dir, 'empty.pem');
    fs.writeFileSync(notCertificates, 'nothing here');
    expect(trustSystemCertificates([path.join(dir, 'missing.pem'), notCertificates])).toBe(null);
    await expect(fetch(url)).rejects.toThrow();
  });

  it('accepts a server whose certificate is installed, and keeps the others', async () => {
    const bundle = path.join(dir, 'cert.pem');
    expect(trustSystemCertificates([path.join(dir, 'missing.pem'), bundle])).toBe(bundle);
    expect((await fetch(url)).status).toBe(200);
    expect(contents(tls.getCACertificates('default'))).toEqual(expect.arrayContaining(contents(own)));
  });

  it('leaves out a damaged certificate and uses the others', async () => {
    tls.setDefaultCACertificates(own);
    const damaged = path.join(dir, 'damaged.pem');
    fs.writeFileSync(damaged, `-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n${fs.readFileSync(path.join(dir, 'cert.pem'))}`);
    expect(trustSystemCertificates([damaged])).toBe(damaged);
    expect((await fetch(url)).status).toBe(200);
  });
});
