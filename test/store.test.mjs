import test from 'node:test'
import assert from 'node:assert/strict'
import { validateConfig, normalizeConfig, passwordRefFor, defaultConfig } from '../lib/store.js'
import { parseSshConfigText } from '../lib/ssh-config.js'

test('validateConfig accepts a valid config and normalizes defaults', () => {
  const config = validateConfig({
    version: 1,
    connections: [
      {
        id: 'c1',
        name: 'nas',
        ssh: {
          host: 'nas.example',
          port: 22,
          user: 'deploy',
          auth: { type: 'key', keyPath: '~/.ssh/id_ed25519' },
          jumps: [{ host: 'gw', port: 2222, user: 'root', auth: { type: 'agent' } }],
        },
      },
    ],
    forwards: [
      { id: 'f1', connectionId: 'c1', type: 'local', localPort: 18080, remotePort: 80 },
      { id: 'f2', connectionId: 'c1', type: 'remote', localPort: 9000, remotePort: 9000 },
      { id: 'f3', connectionId: 'c1', type: 'socks', localPort: 1080 },
    ],
  })
  assert.equal(config.connections.length, 1)
  assert.equal(config.connections[0].enabled, true)
  assert.equal(config.forwards[0].remoteHost, '127.0.0.1')
  assert.equal(config.forwards[1].remoteBindAddr, '127.0.0.1')
  assert.equal(config.forwards[2].localPort, 1080)
})

test('validateConfig allows an empty keyPath (default key fallback)', () => {
  const config = validateConfig({
    version: 1,
    connections: [
      { id: 'c1', name: 'x', ssh: { host: 'h', user: 'u', auth: { type: 'key', keyPath: '' } } },
      { id: 'c2', name: 'y', ssh: { host: 'h', user: 'u', auth: { type: 'key' } } },
    ],
    forwards: [],
  })
  assert.equal(config.connections[0].ssh.auth.keyPath, '')
  assert.equal(config.connections[1].ssh.auth.keyPath, '')
})

test('validateConfig normalizes remote forward target host', () => {
  const config = validateConfig({
    version: 1,
    connections: [
      { id: 'c1', name: 'x', ssh: { host: 'h', user: 'u', auth: { type: 'key', keyPath: '' } } },
    ],
    forwards: [
      { id: 'f1', connectionId: 'c1', type: 'remote', localPort: 3080, remotePort: 8082 },
      { id: 'f2', connectionId: 'c1', type: 'remote', localPort: 3081, remotePort: 8083, remoteHost: '  219.230.74.123 ' },
    ],
  })
  // Missing/empty target host defaults to loopback (ssh -R semantics).
  assert.equal(config.forwards[0].remoteHost, '127.0.0.1')
  assert.equal(config.forwards[0].remoteBindAddr, '127.0.0.1')
  // Explicit target host is trimmed and preserved.
  assert.equal(config.forwards[1].remoteHost, '219.230.74.123')
})

test('validateConfig rejects invalid configs with readable messages', () => {
  assert.throws(
    () =>
      validateConfig({
        version: 1,
        connections: [{ id: 'c1', ssh: { host: '', user: 'u' } }],
        forwards: [],
      }),
    /host/,
  )
  assert.throws(
    () =>
      validateConfig({
        version: 1,
        connections: [{ id: 'c1', ssh: { host: 'h', port: 99999, user: 'u' } }],
        forwards: [],
      }),
    /port/,
  )
  assert.throws(
    () =>
      validateConfig({
        version: 1,
        connections: [{ id: 'c1', ssh: { host: 'h', user: 'u' } }],
        forwards: [{ id: 'f1', connectionId: 'nope', type: 'local', localPort: 1, remotePort: 2 }],
      }),
    /unknown connection/,
  )
  assert.throws(
    () =>
      validateConfig({
        version: 1,
        connections: [
          { id: 'c1', ssh: { host: 'h', user: 'u' } },
          { id: 'c2', ssh: { host: 'h2', user: 'u' } },
        ],
        forwards: [
          { id: 'f1', connectionId: 'c1', type: 'local', localPort: 8080, remotePort: 80 },
          { id: 'f2', connectionId: 'c2', type: 'socks', localPort: 8080 },
        ],
      }),
    /local port 8080/,
  )
  assert.throws(() => validateConfig({ version: 2, connections: [], forwards: [] }), /version/)
})

test('normalizeConfig fills generated ids and keeps extra fields', () => {
  const normalized = normalizeConfig({
    connections: [{ ssh: { host: 'h', user: 'u' } }],
    forwards: [{ connectionId: '', type: 'local', localPort: 1, remotePort: 2, note: 'keep' }],
  })
  assert.match(normalized.connections[0].id, /^conn_/)
  assert.match(normalized.forwards[0].id, /^fwd_/)
  assert.equal(normalized.forwards[0].note, 'keep')
  assert.equal(normalized.connections[0].enabled, true)
})

test('passwordRefFor produces POSIX identifiers', () => {
  assert.equal(passwordRefFor('conn_ab12'), 'DSH_TUNNEL_PW_CONN_AB12')
  assert.equal(passwordRefFor('weird-id!'), 'DSH_TUNNEL_PW_WEIRD_ID_')
})

test('parseSshConfigText extracts hosts and proxy jumps', () => {
  const text = [
    'Host nas',
    '  HostName 10.0.0.5',
    '  User deploy',
    '  Port 2222',
    '  IdentityFile ~/.ssh/id_nas',
    '  ProxyJump gw,user@mid:2200',
    '',
    'Host wildcardish',
    '  HostName example.com',
    '  ProxyCommand ssh -W %h:%p proxy',
    '',
    'Host *',
    '  ServerAliveInterval 60',
    '',
  ].join('\n')
  const hosts = parseSshConfigText(text)
  assert.equal(hosts.length, 2)
  const nas = hosts.find((host) => host.name === 'nas')
  assert.equal(nas.hostName, '10.0.0.5')
  assert.equal(nas.user, 'deploy')
  assert.equal(nas.port, 2222)
  assert.equal(nas.identityFile, '~/.ssh/id_nas')
  assert.deepEqual(nas.proxyJump, [
    { host: 'gw', port: 22, user: '' },
    { host: 'mid', port: 2200, user: 'user' },
  ])
  const wildcardish = hosts.find((host) => host.name === 'wildcardish')
  assert.match(wildcardish.proxyCommand, /proxy/)
})

test('parseSshConfigText handles IPv6 bracketed proxy jumps and defaults', () => {
  const hosts = parseSshConfigText('Host v6\n  HostName ::1\n  ProxyJump [fe80::1]:2222\n')
  assert.equal(hosts.length, 1)
  assert.equal(hosts[0].port, 22)
  assert.deepEqual(hosts[0].proxyJump, [{ host: 'fe80::1', port: 2222, user: '' }])
})

test('defaultConfig shape', () => {
  assert.deepEqual(defaultConfig(), { version: 1, connections: [], forwards: [] })
})