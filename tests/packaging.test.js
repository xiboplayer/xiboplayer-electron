// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
/** The systemd unit written by a packaging script */
const unitOf = (file) => read(file).match(/^\[Unit\][\s\S]*?^WantedBy=.*$/m)[0];

const packages = ['rpm/xiboplayer-electron.spec', 'rpm/xiboplayer-electron-rocky.spec', 'deb/build-deb.sh'];

describe.each(packages)('service in %s', (file) => {
  it('keeps restarting the player however often it fails', () => {
    const unit = unitOf(file);
    expect(unit).toMatch(/^Restart=always$/m);
    expect(unit).toMatch(/^StartLimitIntervalSec=0$/m);
    expect(unit).not.toMatch(/^StartLimitBurst=/m);
  });

  it('writes no core dumps, which would delay the recovery from a crash', () => {
    expect(unitOf(file)).toMatch(/^LimitCORE=0$/m);
  });
});

describe('update of a running player', () => {
  it.each(packages.filter((file) => file.endsWith('.spec')))('%s restarts it', (file) => {
    const script = read(file).match(/^%posttrans\n([\s\S]*?)^%/m)?.[1]; // %postun would run from the old package
    expect(script).toMatch(/^ *\/usr\/lib\/systemd\/systemd-update-helper mark-restart-user-units %\{name\}\.service/m);
  });

  const postinst = read('deb/build-deb.sh').match(/<< 'POSTINST'\n([\s\S]*?)^POSTINST$/m)[1];
  /** Runs the DEB postinst with a stand-in for systemctl; returns the calls */
  const install = (...args) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xiboplayer-deb-'));
    try {
      const log = path.join(dir, 'log');
      fs.writeFileSync(log, '');
      fs.writeFileSync(path.join(dir, 'systemctl'), `#!/bin/sh
case "$1" in
  list-units) echo '  user@1000.service loaded active running User Manager for UID 1000'
              echo '  user@1001.service loaded active running User Manager for UID 1001' ;;
  *) echo "$*" >> '${log}'; exit 1 ;;
esac
`, { mode: 0o755 });
      execFileSync('sh', ['-c', postinst, 'postinst', ...args], { env: { PATH: `${dir}:${process.env.PATH}` } });
      return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  };

  it.skipIf(!fs.existsSync('/run/systemd/system'))('the DEB restarts it for every logged-in user', () => {
    expect(install('configure', '0.7.22')).toEqual([
      '--user -M 1000@ daemon-reload', '--user -M 1000@ try-restart xiboplayer.service',
      '--user -M 1001@ daemon-reload', '--user -M 1001@ try-restart xiboplayer.service',
    ]);
  });

  it('the DEB restarts nothing on a first installation', () => {
    expect(install('configure', '')).toEqual([]);
  });
});
