# dsh-ssh-tunnel-manager

English | [简体中文](README.zh.md)

General-purpose SSH tunnel manager for [DeepSeek Harness](https://github.com/deepseek-ai/dsh).
DSH itself becomes the tunnel daemon: define SSH connections and forward rules,
and DSH connects them at startup, keeps them alive, reconnects with exponential
backoff, and closes them on exit.

Manage everything in **Settings → SSH 隧道 / SSH tunnels**.

## Features

- **Connections**: host/port/user with key-file (incl. passphrase), password,
  or SSH-agent auth; multi-level jump chains (ProxyJump semantics).
- **Forward rules**, any number per connection:
  - `-L` local port forward (`127.0.0.1:local → remote`)
  - `-R` remote port forward (target host defaults to `127.0.0.1`,
    configurable; subject to the server's `GatewayPorts`)
  - SOCKS5 proxy (`-D` semantics, TCP CONNECT only)
- **Lifecycle**: connect on DSH start, exponential-backoff reconnect
  (1s → 30s, configurable), graceful teardown on exit; live status and a
  recent-events log in the settings UI (3s polling).
- **Security defaults**: listeners bind `127.0.0.1` only; server host keys are
  pinned on first use (accept-new) and a changed key is refused; passwords and
  key passphrases go through the DSH credentials service (0600 file fallback);
  the host API is loopback-only behind the standard web auth plus a custom
  header check.
- **Key ergonomics**: empty key path falls back to the default identities
  (`~/.ssh/id_ed25519` → `id_ecdsa` → `id_rsa`); a dropdown lists the
  `id_*` keys found in `~/.ssh` (names/paths only, contents never read).
- **Import**: read hosts from `~/.ssh/config` (HostName/User/Port/IdentityFile/
  ProxyJump; `Include`/`Match` and `ProxyCommand` are not supported — the UI
  warns about the latter).

## Install

Once published to npm, in the Web GUI: **Plugins → Add plugin →** type
`dsh-ssh-tunnel-manager` — or the GitHub spec
`github:Renzishi/dsh-ssh-tunnel-manager` — and DSH installs and enables the
bundle for the profile.

From a local checkout (development): pick the directory in the same dialog;
run `npm install` there first if `node_modules` is absent (all dependencies
are pure JS — no compiler needed).

Requires DSH 0.2.3-alpha.4 or newer — no upper bound (see `engines.dsh`
in `package.json`).

> **Install troubleshooting:** if the installer reports `ERR_PNPM_IGNORED_BUILDS`
> mentioning `ssh2` / `cpu-features`, that is pnpm's build-script policy blocking
> ssh2's *optional* native accelerator scripts. The plugin runs fine without them
> (pure-JS fallback — no compiler needed). To silence the error, run
> `pnpm approve-builds` in your DSH profile directory, or add `ssh2: true` and
> `'cpu-features': true` under `allowBuilds:` in the profile's `pnpm-workspace.yaml`.

Windows users: prefer key-file auth (the built-in OpenSSH agent has limited
ssh2 compatibility); see [README.zh.md](README.zh.md) for Windows-specific
notes in Chinese.

## Develop / test

```sh
npm test               # hermetic in-process ssh2 server tests (no network needed)
```

The suite covers config validation, the SOCKS5 state machine, and end-to-end
tunnels (-L, SOCKS, jump chains, reconnect, host-key pinning) against an
in-process ssh2 server, plus client-render smoke tests.

## Project layout

```
index.js            host half: config schema, API routes, engine lifecycle
client.js           client half: the Settings → SSH tunnels section
lib/engine.js       connection runners, jump chains, -L/-R/SOCKS, reconnect
lib/store.js        config persistence, validation, known-hosts pinning, secrets
lib/socks5.js       minimal SOCKS5 server (CONNECT)
lib/ssh-config.js   ~/.ssh/config parser for the import dialog
lib/util.js         small stream/error helpers
locale/             zh + en dictionaries (host-side metadata)
docs/DETAIL.md      full Chinese guide
test/               node:test suites (run via npm test)
```

## Known limitations (v1)

- No `.ppk` (PuTTY) keys, no `ProxyCommand`, no 2FA/keyboard-interactive.
- SOCKS5 is TCP CONNECT only (no UDP ASSOCIATE).
- `-R` depends on the SSH server's `GatewayPorts`/`AllowTcpForwarding`.
- Import does not expand `Include` or evaluate `Match` blocks.
- Windows' built-in OpenSSH agent has limited compatibility with ssh2;
  prefer key-file auth.
- No agent tools are registered (by design, for v1).

## License

GPL-2.0-only — see [LICENSE](LICENSE).

Copyright (c) 2026 renzishi
