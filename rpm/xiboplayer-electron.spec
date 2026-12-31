%global debug_package %{nil}

# Electron bundles Chromium which links legacy compat stubs (libc.so,
# libdl.so.2, libpthread.so.0, librt.so.1).  On Fedora 38+ these are
# all merged into glibc / libc.so.6.  Filter them so dnf doesn't pull
# in glibc-devel or fail to resolve.
# Also filter the bundled libffmpeg.so (shipped inside the Electron tree).
%global __requires_exclude ^(libc\\.so\\(\\)|libdl\\.so\\.2|libpthread\\.so\\.0|librt\\.so\\.1|libffmpeg\\.so)

# The bundled libraries are private to Electron. Without this filter the package
# claims to provide libvulkan.so.1, so dnf does not install vulkan-loader and
# every GTK 4 program on the machine fails to start.
%global __provides_exclude_from ^%{_libdir}/xiboplayer-electron/.*$

Name:           xiboplayer-electron
Version:        0.7.27
Release:        1%{?dist}
Summary:        Xibo digital signage player (Electron)

License:        AGPL-3.0-or-later
URL:            https://xiboplayer.org
Source0:        %{name}-%{version}-linux-unpacked.tar.gz

ExclusiveArch:  x86_64 aarch64
BuildRequires:  systemd-rpm-macros

# Bundled components — Fedora Packaging Guidelines §Bundling
Provides:       bundled(electron) = 40

Requires:       gtk3
Requires:       nss
Requires:       alsa-lib
Requires:       mesa-libgbm
Requires:       at-spi2-core
Requires:       libXtst
Requires:       xdg-utils
Recommends:     libva
Recommends:     mesa-dri-drivers

%description
Xibo Player wrapped in Electron for desktop and kiosk digital signage.
Provides a native application with built-in HTTP server, offline support,
system tray integration, and automatic launch via systemd.

%prep
%setup -q -n linux-unpacked

%build
# Pre-built Electron binary — nothing to compile

%install
# Electron app bundle
install -dm755 %{buildroot}%{_libdir}/%{name}
cp -a * %{buildroot}%{_libdir}/%{name}/

# Wrapper script
install -Dm755 /dev/stdin %{buildroot}%{_bindir}/%{name} << 'WRAPPER'
#!/bin/bash
# Chromium ends at once where it cannot set up its sandbox, and always as root:
# a screen which plays without the sandbox is better than a black one
if [ "$EUID" -eq 0 ] || ! unshare --map-current-user --pid --net --fork true 2>/dev/null; then
    echo "WARNING: no user namespaces here, the player starts without the Chromium sandbox" >&2
    set -- --no-sandbox "$@"
fi
exec %{_libdir}/xiboplayer-electron/xiboplayer "$@"
WRAPPER

# Desktop entry
install -Dm644 /dev/stdin %{buildroot}%{_datadir}/applications/%{name}.desktop << 'DESKTOP'
[Desktop Entry]
Name=XiboPlayer Electron
Comment=Digital Signage Player for Xibo CMS (Electron)
Exec=xiboplayer-electron
Icon=xiboplayer
Terminal=false
Type=Application
Categories=Utility;
Keywords=signage;digital;kiosk;xibo;
StartupWMClass=xiboplayer
DESKTOP

# Icon
install -Dm644 %{buildroot}%{_libdir}/%{name}/resources/app.asar.unpacked/resources/pwa/favicon.png \
    %{buildroot}%{_datadir}/icons/hicolor/256x256/apps/xiboplayer.png 2>/dev/null || \
    echo "Icon not found in unpacked resources, skipping"

# Minimal config (copied to ~/.config/xiboplayer/ on first run)
install -Dm644 config.json \
    %{buildroot}%{_datadir}/%{name}/config.json

# Full config reference with all options documented
install -Dm644 config.json.example \
    %{buildroot}%{_docdir}/%{name}/config.json.example

# Documentation
install -Dm644 CONFIG.md \
    %{buildroot}%{_docdir}/%{name}/CONFIG.md
install -Dm644 README.md \
    %{buildroot}%{_docdir}/%{name}/README.md

# Config management scripts and templates
install -Dm755 configs/apply.sh \
    %{buildroot}%{_datadir}/%{name}/configs/apply.sh
install -Dm755 configs/clean.sh \
    %{buildroot}%{_datadir}/%{name}/configs/clean.sh
install -Dm644 configs/secrets.env.example \
    %{buildroot}%{_datadir}/%{name}/configs/secrets.env.example
for tmpl in configs/electron-*.json; do
    install -Dm644 "$tmpl" \
        %{buildroot}%{_datadir}/%{name}/configs/$(basename "$tmpl")
done

# Systemd user service
install -Dm644 /dev/stdin %{buildroot}%{_userunitdir}/%{name}.service << 'SERVICE'
[Unit]
Description=Xibo Player - Digital Signage (Electron)
After=graphical-session.target
Wants=graphical-session.target
PartOf=graphical-session.target
Documentation=https://github.com/xiboplayer/xiboplayer-electron
# Never give up: nobody is there to start the player again
StartLimitIntervalSec=0

[Service]
Type=simple
ExecStart=%{_bindir}/xiboplayer-electron
Restart=always
RestartSec=5
Environment=NODE_ENV=production
TimeoutStopSec=15
TimeoutStopFailureMode=terminate
KillMode=mixed
KillSignal=SIGTERM
FinalKillSignal=SIGKILL
LimitCORE=0
StandardOutput=journal
StandardError=journal
SyslogIdentifier=xiboplayer-electron

[Install]
WantedBy=graphical-session.target
SERVICE

%files
%{_bindir}/%{name}
%{_libdir}/%{name}/
%{_datadir}/%{name}/
%{_docdir}/%{name}/
%{_datadir}/applications/%{name}.desktop
%{_userunitdir}/%{name}.service

%post
# Register alternatives (lower priority than Chromium)
alternatives --install %{_bindir}/xiboplayer xiboplayer %{_bindir}/%{name} 50

touch --no-create %{_datadir}/icons/hicolor &>/dev/null || :
gtk-update-icon-cache %{_datadir}/icons/hicolor &>/dev/null || :

%preun
if [ "$1" -eq 0 ]; then
    alternatives --remove xiboplayer %{_bindir}/%{name}
fi

%posttrans
# After an update a running player must not go on with the old version. This runs from
# the new package, so it also works when the old one did not restart anything. Only
# players that are running are restarted.
if [ -x /usr/lib/systemd/systemd-update-helper ]; then
    /usr/lib/systemd/systemd-update-helper mark-restart-user-units %{name}.service || :
fi

%postun
if [ $1 -eq 0 ] ; then
    touch --no-create %{_datadir}/icons/hicolor &>/dev/null
    gtk-update-icon-cache %{_datadir}/icons/hicolor &>/dev/null || :
fi

%changelog
* Thu Dec 31 2026 Pau Aliagas <pau@xiboplayer.org> - 0.7.27-1
- @xiboplayer/* 0.7.27
- fix: start a layout only when the files of its widgets are here, so that no widget is missing
- fix: a layout whose time is over keeps its last picture until the next one is ready
- fix: keep the rotation going when a layout cannot be shown
- fix: keep a complete video file when its playback fails, instead of downloading it again
- fix: keep a looping video going, and show a widget that arrives late
- fix: play a layout pushed by the CMS until its time is over, then go on with the schedule
- fix: a layout that the CMS puts in the queue waits for its turn
- fix: send the CMS the screenshot that it asks for
- fix: run widgets only while they are seen
- fix: count every finished play exactly once, also the play that is cut when the player stops
- fix: keep CSS files in which the CMS put its own links, so that texts use the fonts of the CMS
- fix: PDFs with photographs need much less memory without a graphics card
- fix: the pages of a PDF follow each other without a white gap, each for its full time
- fix: each display shows its own layout of a synchronised event, and a single layout starts again on all of them together
- fix: a screen joins the lead of its own CMS, and the lead can change without a restart
- fix: say on an empty screen what the player waits for
- fix: save settings that come without the CMS address
- fix: answer a request for a part of a large file with the right bytes
- fix(electron): start the player with the Chromium sandbox
- fix(chromium): keep the browser's limit on history calls

* Thu Dec 31 2026 Pau Aliagas <pau@xiboplayer.org> - 0.7.26-1
- @xiboplayer/* 0.7.26
- fix: show a layout that changed in the CMS under the same number

* Wed Dec 30 2026 Pau Aliagas <pau@xiboplayer.org> - 0.7.25-1
- @xiboplayer/* 0.7.25
- fix: restart after updates on Rocky, skip unreadable certificates, document Debian
- fix!: check certificates by default and trust those of the system
- fix(capture): give the page itself when it asks to capture the screen
- fix: do not start two players at login
- fix: leave the answers of the local server as they are
- fix: never lose the display's identity over a damaged config.json
- fix: pointer after a reload, page log and stuck screenshots
- fix(packaging): restart a running player after an update
- fix: give the sync relay the port set in the CMS
- fix: run CMS commands that contain a pipe
- fix: keep the window on the player and limit what other sites get
- fix: keep secrets out of the log and config.json private
- fix: recover from a page that hangs, fails to load or keeps crashing
- fix: do not wait for a click when the port is taken
- fix: end the process when start-up fails
- fix(service): never stop restarting the player
- fix(rpm): do not claim to provide the bundled libraries

* Wed Nov 18 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.23-1
- Build RPMs for Fedora 44 and 45; bump @xiboplayer/* to 0.7.23

* Thu Apr 16 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.22-1
- Datasource package with dedup/cache/offline, @xiboplayer/expr XPath runtime + xp:state store, xpIf runtime gating in renderer, setSyncGroup API with layout-tag sync bridge, window.xpDatasource in widget iframe context

* Thu Apr 16 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.21-2
- Fix tray icon not loading: include resources/icon.png in app.asar

* Thu Apr 16 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.21-1
- GPU fix followup: lower best_rank init so virtio rank -1 is selectable (bug in 0.7.20 virtual-GPU detection)

* Thu Apr 16 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.20-1
- GPU detection: virtio-gpu / QEMU / VMware SVGA force software rendering to avoid crash loop (MODE_CREATE_DUMB EACCES). Real GPUs unchanged. Opt-out via XIBOPLAYER_FORCE_GPU=1.

* Tue Apr 14 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.19-1
- Stability fixes + chromium instrumentation: proxy crash on closed client stream, stale-cache age log calculation, chromium launcher renderer log forwarding, SECURITY.md, SBOM CI.

* Sun Apr 12 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.18-1
- Layout transitions and xmds reliability fixes

* Wed Apr 08 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.17-1
- Fix CmsApiClient.uploadMediaUrl to target /library/uploadUrl (xibo-players/xiboplayer#332). BREAKING: signature changes to uploadMediaUrl(url, type, {optionalName}).

* Tue Apr 07 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.16-1
- Fix setup redirect loop, add GPU tile/renderer/msaa flags, rebrand to xiboplayer, switch default to Chromium

* Sat Apr 04 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.15-1
- Security fixes (XSS, TLS bypass, secret redaction), bug fixes (EventEmitter.once, GPU sort, insertCSS leak, dead deps), shared GPU/memory module, popup suppression, Chromium memory tier sync

* Sat Apr 04 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.14-1
- Security fixes (XSS, TLS), bug fixes (EventEmitter, GPU sort, insertCSS, dead deps), shared GPU module

* Thu Apr 02 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.13-1
- Integration tests, overlay tests, Docker Compose CMS stack, nightly CI

* Thu Apr 02 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.12-1
- Split Vite builds for SW isolation, major dependency upgrades (vite 8, typescript 6, pdfjs-dist 5), PDF worker fix, e2e port fix

* Wed Apr 01 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.11-1
- Optional XIBOPLAYER_DEBUG_PORT for CDP monitoring, player selection wizard, relative setup.html path

* Mon Mar 30 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.10-1
- ContentStore deferred on first boot, unclutter Recommends, Ed25519 GPG key

* Sun Mar 29 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.9-1
- GPU rasterization (91% to 5% CPU), preload race fix, 512x512 tiles

* Fri Mar 27 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.8-1
- GPU auto-detection, layout stall fix, HLS/iframe cleanup, GPU crash recovery, config packaging in RPM/DEB

* Thu Mar 26 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.7-1
- Triple preload fix, video GPU buffer release, stripped Chrome services for stable Chromium kiosk

* Wed Mar 25 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.6-1
- Timer deferral fix, offline playback, download/cache race fixes, Electron 41 with --no-zygote GPU fix, Chromium kiosk optimization

* Tue Mar 24 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.5-2
- Upgrade Electron 40.8.3 to 41.0.3 (Chrome 144 to 146)
- Fix pnpm onlyBuiltDependencies for Electron postinstall

* Mon Mar 23 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.5-1
- Store protocol 204, zero console errors, logger override, timeline badge fix

* Sun Mar 22 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.4-1
- Preloaded video autoplay and duration tracking fix, refactoring, 1629 tests

* Sat Mar 21 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.3-1
- Safe chunked download chain: write locks, timeout scaling, auth persistence (#285)

* Fri Mar 20 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.2-1
- Shared content cache across instances, startup layout storm fix, Playwright e2e tests, POST /config controls fix, cache migration via hardlinks

* Thu Mar 19 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.1-1
- mDNS auto-discovery for zero-config video walls, CORE_EVENTS constants, shared openIDB helper, setup.html Electron fix

* Tue Mar 17 2026 Pau Aliagas <linuxnow@gmail.com> - 0.7.0-1
- Cross-device multi-display sync with <8ms precision, 12 choreography effects, token-authenticated WebSocket relay, unified prepare/show layout flow, sync status overlay, setup focus fix, instance-aware Chromium data dirs

* Fri Mar 13 2026 Pau Aliagas <linuxnow@gmail.com> - 0.6.13-1
- fix: serve XMDS dependencies from media/file fallback, fix CMS custom volume mount persistence

* Fri Mar 13 2026 Pau Aliagas <linuxnow@gmail.com> - 0.6.12-1
- XMDS file download caching, idempotent cache-through architecture, X-Cms-Download-Url header for XMDS-only CMSes, fix layout XLF 500 errors on XMDS transport

* Thu Mar 12 2026 Pau Aliagas <linuxnow@gmail.com> - 0.6.11-1
- Native XMR client replacing upstream framework, DataConnector refreshAll fix, timeline overlay duration fix, AGPL-3.0 license, clientCode 400 registration

* Sun Mar 08 2026 Pau Aliagas <linuxnow@gmail.com> - 0.6.8-1
- Fix double layoutEnd emit, HTTP 304 retry bug, XLF media cache check, double-pop race, proxy stale-cache fallback, add proxy response timing and log timestamps

* Sun Mar 08 2026 Pau Aliagas <linuxnow@gmail.com> - 0.6.7-1
- fix: store layout durations as write-once facts, prevent startup double-pop

* Sat Mar 07 2026 Pau Aliagas <linuxnow@gmail.com> - 0.6.6-1
- Tiered screenshot capture (getDisplayMedia + html2canvas fallback), fix layout storm on fresh start via preparingLayoutId guard, fix timeline duration key mismatch, handle unconfigured CMS download window, HLS stream proxy, auto-approve screen capture in Chromium

* Fri Mar 06 2026 Pau Aliagas <linuxnow@gmail.com> - 0.6.5-1
- fix: eliminate XMR WebSocket connection leak, delegate reconnection to framework, add XMR disconnected warning in top bar

* Fri Mar 06 2026 Pau Aliagas <linuxnow@gmail.com> - 0.6.4-1
- Features: cross-device sync, shell commands, per-CMS storage, video controls. Fixes: FD leak, V8 OOM, video duration, timeline overlay. Refactor: canonical /player/api/v2 path, CmsClient interface.

* Thu Mar 05 2026 Pau Aliagas <linuxnow@gmail.com> - 0.6.3-1
- Canvas regions, protocol auto-detect, persistent durations, XIC handlers, download resume, vitest 4 upgrade

* Wed Mar 04 2026 Pau Aliagas <linuxnow@gmail.com> - 0.6.2-1
- fix: expire current layout when schedule changes, fix: multi-widget playlist cycling, fix: layout background fallback for storedAs filenames, refactor: single source of truth for layout duration calculation

* Tue Mar 03 2026 Pau Aliagas <linuxnow@gmail.com> - 0.6.1-1
- feat: switch default clientType from chromeOS to linux, fix: keyboard shortcuts on Wayland and quit for Chromium kiosk, fix: replace globalShortcut with Menu accelerators for Wayland (Electron), refactor: use shared packaging library for build scripts, fix: remove per-build repo update trigger race conditions

* Mon Mar 02 2026 Pau Aliagas <linuxnow@gmail.com> - 0.6.0-1
- REST v2 transport with auto-detection, chunked download resume, shared config extraction (extractPwaConfig), cert warning overlay fix, download overlay fix

* Sun Mar 01 2026 Pau Aliagas <linuxnow@gmail.com> - 0.5.20-1
- Fix memory leaks: PDF single-canvas rendering with page.cleanup(), event listener cleanup on widget hide, HLS instance destroy, blob URL tracking

* Sat Feb 28 2026 Pau Aliagas <linuxnow@gmail.com> - 0.5.19-1
- PDF multi-page cycling, SSL cert relaxation (relaxSslCerts), configurable log levels, config passthrough fixes

* Sat Feb 28 2026 Pau Aliagas <linuxnow@gmail.com> - 0.5.18-1
- Fix proxy crash, improve kill patterns, forward proxy logs to DevTools

* Sat Feb 28 2026 Pau Aliagas <linuxnow@gmail.com> - 0.5.17-1
- Decouple Electron from SDK monorepo, fix cache clearing

* Fri Feb 27 2026 Pau Aliagas <linuxnow@gmail.com> - 0.5.16-3
- Add system default config.json for first-run copy to user config directory
- Install full config reference (config.json.example) and docs to /usr/share/doc
- Add optional Google Geolocation API key support (googleGeoApiKey)
- Add config.json controls for keyboard shortcuts and mouse hover
- Add transport config option (auto/xmds) for unpatched Xibo CMS
