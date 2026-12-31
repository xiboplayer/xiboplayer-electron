// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2024-2026 Pau Aliagas <pau@xiboplayer.org>
import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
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

describe('sandbox', () => {
  const inTempDir = (use) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xiboplayer-start-'));
    try {
      return use(dir);
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  };

  /** Runs the launcher with stand-ins for the player and for what the sandbox needs */
  const start = (file, sandbox, ...args) => inTempDir((dir) => {
    const launcher = read(file).match(/<< 'WRAPPER'\n([\s\S]*?)^WRAPPER$/m)[1]
      .replaceAll(/%\{_libdir\}\/xiboplayer-electron|\/usr\/lib\/xiboplayer/g, dir);
    const script = (name, text) => fs.writeFileSync(path.join(dir, name), text, { mode: 0o755 });
    script('launcher', launcher);
    script('xiboplayer', '#!/bin/bash\nprintf "%s\\n" "$@"');
    script('unshare', `#!/bin/bash\n[[ " $* " == *" --map-current-user --pid --net "* ]] && ${sandbox}`);
    script('chrome-sandbox', `#!/bin/bash\n[ "$SBX_CHROME_API_RQ" = 1 ] && { : <&7; } && ${sandbox}`); // as the real one does
    const { stdout, stderr } = spawnSync(path.join(dir, 'launcher'), args,
      { env: { PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8' });
    return { args: stdout.trimEnd().split('\n'), stderr };
  });

  describe.each(packages)('%s', (file) => {
    it('is not switched off by the service', () => {
      expect(unitOf(file)).toMatch(/^ExecStart=\S+$/m);
    });

    it.skipIf(process.getuid() === 0)('is on where the system allows it', () => {
      expect(start(file, 'true', '--port=8765', 'a b')).toEqual({ args: ['--port=8765', 'a b'], stderr: '' });
    });

    it('is off, with a warning in the log, where the player would not start with it', () => {
      const { args, stderr } = start(file, 'false', '--port=8765', 'a b');
      expect(args).toEqual(['--no-sandbox', '--port=8765', 'a b']);
      expect(stderr).toMatch(/^WARNING: .*without the Chromium sandbox/);
    });
  });

  it('has its setuid helper in the DEB, for systems which restrict user namespaces', () => inTempDir((dir) => {
    const app = path.join(dir, 'dist-packages/linux-unpacked');
    fs.mkdirSync(app, { recursive: true });
    fs.writeFileSync(path.join(app, 'chrome-sandbox'), '', { mode: 0o755 });
    fs.mkdirSync(path.join(dir, 'deb'));
    fs.writeFileSync(path.join(dir, 'deb/build-deb.sh'), read('deb/build-deb.sh'));
    for (const file of ['config.json', 'config.json.example', 'CONFIG.md', 'README.md']) fs.writeFileSync(path.join(dir, file), '');
    fs.writeFileSync(path.join(dir, 'lib-deb.sh'), `
pkg_create_deb_tree() {
  PKGDIR="$BUILD_ROOT/tree"
  mkdir -p "$PKGDIR"/{DEBIAN,usr/bin,usr/lib/systemd/user,usr/share/applications,usr/share/doc/$PKG_NAME}
}
for step in detect_arch parse_version write_control build_binary_deb show_result_deb build_source_deb; do
  eval "pkg_$step() { :; }"
done
`);
    execFileSync('bash', [path.join(dir, 'deb/build-deb.sh')], { env: { ...process.env, PKG_LIB_DEB: path.join(dir, 'lib-deb.sh') } });
    const { mode } = fs.statSync(path.join(dir, 'deb-pkg/tree/usr/lib/xiboplayer/chrome-sandbox'));
    expect((mode & 0o7777).toString(8)).toBe('4755');
  }));
});
