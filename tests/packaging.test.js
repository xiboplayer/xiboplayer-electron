// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';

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
