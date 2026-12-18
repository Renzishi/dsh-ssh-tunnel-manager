/**
 * Hermetic engine tests: an in-process ssh2 server stands in for a real
 * sshd, so -L, SOCKS, reconnect, and host-key pinning are all exercised
 * without touching the network beyond loopback.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ssh2 from 'ssh2'
import { TunnelManager, resolveDefaultKeyPath, connectStage } from '../lib/engine.js'
import { Store } from '../lib/store.js'

const { Server: SSHServer } = ssh2

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(fn, timeoutMs = 10000, intervalMs = 50) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (fn()) return true
    await delay(intervalMs)
  }
  return false
}

function makeHostKey() {
  // ssh2 parses PKCS#1 PEM ("RSA PRIVATE KEY") and OPENSSH format keys;
  // PKCS#8 ed25519 is not supported by its key parser.
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  })
  return privateKey
}

function startHttpTarget() {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('pong')
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
}

function startEchoTarget() {
  const server = net.createServer((socket) => {
    socket.on('error', () => {})
    socket.on('data', (data) => socket.write(data))
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
}

function startSshServer({ hostKey, password, fixedPort, acceptPublicKey = false }) {
  // ssh2 emits 'authentication'/'tcpip' on the per-connection session, not
  // on the Server instance; register them in the connection callback.
  const sessions = new Set()
  const remoteListeners = new Set()
  const server = new SSHServer({ hostKeys: [hostKey] }, (session) => {
    sessions.add(session)
    session.on('error', () => {})
    session.on('close', () => sessions.delete(session))
    session.on('authentication', (ctx) => {
      if (ctx.method === 'publickey' && acceptPublicKey) ctx.accept()
      else if (ctx.method === 'password' && ctx.password === password) ctx.accept()
      else ctx.reject()
    })
    // -L support: bridge direct-tcpip channels to the requested target.
    // The 'tcpip' event data carries { destIP, destPort, srcIP, srcPort }.
    session.on('tcpip', (accept, reject, info) => {
      const upstream = net.connect(info.destPort, info.destIP || '127.0.0.1', () => {
        let stream
        try {
          stream = accept()
        } catch {
          upstream.destroy()
          return
        }
        stream.on('error', () => upstream.destroy())
        upstream.on('error', () => stream.destroy())
        stream.on('close', () => upstream.destroy())
        upstream.on('close', () => stream.destroy())
        stream.pipe(upstream)
        upstream.pipe(stream)
      })
      upstream.once('error', () => {
        try {
          reject()
        } catch {
          /* ignore */
        }
      })
    })
    // -R support: accept tcpip-forward requests, bind the port locally, and
    // deliver incoming connections to the client as forwarded-tcpip channels.
    // The client only emits 'tcp connection' when the channel's bound
    // address:port matches what forwardIn registered, so pass the request's
    // bindAddr/bindPort as the channel's bound pair.
    session.on('request', (accept, reject, name, data) => {
      if (name !== 'tcpip-forward') {
        try {
          reject && reject()
        } catch {
          /* ignore */
        }
        return
      }
      const addr = data.bindAddr || '127.0.0.1'
      const listener = net.createServer((conn) => {
        conn.on('error', () => {})
        session.forwardOut(
          addr,
          data.bindPort,
          conn.remoteAddress || '127.0.0.1',
          conn.remotePort || 0,
          (err, channel) => {
            if (err || !channel) {
              conn.destroy()
              return
            }
            channel.on('error', () => conn.destroy())
            channel.on('close', () => conn.destroy())
            conn.on('close', () => channel.destroy())
            conn.pipe(channel)
            channel.pipe(conn)
          },
        )
      })
      listener.once('error', () => {
        try {
          reject && reject()
        } catch {
          /* ignore */
        }
      })
      listener.listen(data.bindPort, addr, () => {
        remoteListeners.add(listener)
        try {
          accept && accept()
        } catch {
          /* ignore */
        }
      })
    })
  })
  server.on('error', () => {})
  server.sessions = sessions
  server.remoteListeners = remoteListeners
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(fixedPort || 0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve(server)
    })
  })
}

function closeServer(server) {
  for (const listener of server.remoteListeners || []) {
    try {
      listener.close()
    } catch {
      /* ignore */
    }
  }
  return new Promise((resolve) => {
    try {
      server.close(() => resolve())
    } catch {
      resolve()
    }
  })
}

/**
 * Simulate a server crash: destroy live sessions (net.Server.close() would
 * otherwise wait for them, and the client would never see the drop), then
 * stop listening.
 */
async function killServer(server) {
  for (const session of server.sessions || []) {
    try {
      session._sock?.destroy()
    } catch {
      /* ignore */
    }
  }
  await closeServer(server)
}

function makeCredentials(secretMap) {
  return {
    async resolve(ref) {
      return secretMap[ref]
    },
    async set(ref, value) {
      secretMap[ref] = value
    },
    async unset(ref) {
      delete secretMap[ref]
    },
    async describe(ref) {
      return { configured: Boolean(secretMap[ref]) }
    },
  }
}

function baseConfig(sshPort, overrides = {}) {
  return {
    version: 1,
    connections: [
      {
        id: 'c1',
        name: 'test-conn',
        enabled: true,
        ssh: {
          host: '127.0.0.1',
          port: sshPort,
          user: 'tester',
          auth: { type: 'password', passwordRef: 'PW' },
          ...overrides.ssh,
        },
      },
    ],
    forwards: overrides.forwards || [],
  }
}

test('-L and SOCKS forwards work end-to-end and survive a server restart', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-engine-'))
  const store = new Store({ dataDir: dir })
  const secrets = { PW: 'secret' }
  const credentials = makeCredentials(secrets)

  const httpTarget = await startHttpTarget()
  const httpPort = httpTarget.address().port
  const echoTarget = await startEchoTarget()
  const echoPort = echoTarget.address().port
  const hostKey = makeHostKey()
  let sshServer = await startSshServer({ hostKey, password: 'secret' })
  const sshPort = sshServer.address().port

  const manager = new TunnelManager({
    store,
    tunables: { reconnectBaseDelayMs: 200, reconnectMaxDelayMs: 1000, readyTimeoutMs: 5000 },
    credentials,
  })
  manager.start()
  t.after(async () => {
    manager.stop()
    httpTarget.close()
    echoTarget.close()
    await closeServer(sshServer)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  manager.reconcile(
    baseConfig(sshPort, {
      forwards: [
        { id: 'f-local', connectionId: 'c1', type: 'local', localPort: 0, remoteHost: '127.0.0.1', remotePort: httpPort, enabled: true },
        { id: 'f-socks', connectionId: 'c1', type: 'socks', localPort: 0, enabled: true },
      ],
    }),
  )

  assert.ok(
    await waitFor(() => manager.state().connections[0]?.phase === 'connected'),
    'connection should reach connected phase',
  )
  // Host key was pinned on first connect (accept-new).
  assert.ok(store.lookupHostKey('127.0.0.1', sshPort), 'host key should be pinned')

  const status = manager.state().connections[0]
  const localForward = status.forwards.find((f) => f.id === 'f-local')
  const socksForward = status.forwards.find((f) => f.id === 'f-socks')
  assert.ok(localForward.active && localForward.boundPort > 0, 'local forward listening')
  assert.ok(socksForward.active && socksForward.boundPort > 0, 'socks forward listening')

  // -L: HTTP through the tunnel.
  const response = await fetch(`http://127.0.0.1:${localForward.boundPort}/`, {
    signal: AbortSignal.timeout(6000),
  })
  assert.equal(response.status, 200)
  assert.equal(await response.text(), 'pong')

  // -D: manual SOCKS5 CONNECT to the echo target.
  const socksSocket = net.connect(socksForward.boundPort, '127.0.0.1')
  await new Promise((resolve, reject) => {
    socksSocket.once('connect', resolve)
    socksSocket.once('error', reject)
  })
  let socksBuf = Buffer.alloc(0)
  socksSocket.on('data', (chunk) => {
    socksBuf = Buffer.concat([socksBuf, chunk])
  })
  const wantBytes = async (count) => {
    const start = Date.now()
    while (socksBuf.length < count) {
      assert.ok(Date.now() - start < 5000, 'timeout waiting for socks bytes')
      await delay(20)
    }
    const out = socksBuf.subarray(0, count)
    socksBuf = socksBuf.subarray(count)
    return out
  }
  socksSocket.write(Buffer.from([0x05, 0x01, 0x00]))
  assert.deepEqual([...(await wantBytes(2))], [0x05, 0x00])
  const socksRequest = Buffer.alloc(10)
  socksRequest.writeUInt8(0x05, 0)
  socksRequest.writeUInt8(0x01, 1)
  socksRequest.writeUInt8(0x00, 2)
  socksRequest.writeUInt8(0x01, 3)
  socksRequest.writeUInt8(127, 4)
  socksRequest.writeUInt8(0, 5)
  socksRequest.writeUInt8(0, 6)
  socksRequest.writeUInt8(1, 7)
  socksRequest.writeUInt16BE(echoPort, 8)
  socksSocket.write(socksRequest)
  assert.equal((await wantBytes(10))[1], 0x00, 'socks reply success')
  socksSocket.write('ping')
  assert.equal((await wantBytes(4)).toString(), 'ping')
  socksSocket.destroy()

  // Reconnect: kill the SSH server, restart it on the same port with the
  // same host key; the tunnel must come back by itself.
  await killServer(sshServer)
  assert.ok(
    await waitFor(() => ['reconnecting', 'error'].includes(manager.state().connections[0]?.phase)),
    'should notice the drop',
  )
  sshServer = await startSshServer({ hostKey, password: 'secret', fixedPort: sshPort })
  assert.ok(
    await waitFor(() => manager.state().connections[0]?.phase === 'connected', 20000),
    'should reconnect automatically',
  )
  const response2 = await fetch(`http://127.0.0.1:${localForward.boundPort}/`, {
    signal: AbortSignal.timeout(6000),
  })
  assert.equal(await response2.text(), 'pong', '-L tunnel works after reconnect')
})

test('host key mismatch is rejected', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-mismatch-'))
  const store = new Store({ dataDir: dir })
  const secrets = { PW: 'secret' }

  const httpTarget = await startHttpTarget()
  const hostKey1 = makeHostKey()
  const hostKey2 = makeHostKey()
  let sshServer = await startSshServer({ hostKey: hostKey1, password: 'secret' })
  const sshPort = sshServer.address().port

  const manager = new TunnelManager({
    store,
    tunables: { reconnectBaseDelayMs: 200, reconnectMaxDelayMs: 1000, readyTimeoutMs: 5000 },
    credentials: makeCredentials(secrets),
  })
  manager.start()
  t.after(async () => {
    manager.stop()
    httpTarget.close()
    await closeServer(sshServer)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  manager.reconcile(baseConfig(sshPort, { forwards: [] }))
  assert.ok(
    await waitFor(() => manager.state().connections[0]?.phase === 'connected'),
    'first connection should succeed and pin the host key',
  )

  // Swap in a server with a different host key on the same port.
  await killServer(sshServer)
  sshServer = await startSshServer({ hostKey: hostKey2, password: 'secret', fixedPort: sshPort })
  // The runner cycles error → reconnecting → error; the mismatch message is
  // the durable signal (the 'error' phase only lives microseconds).
  assert.ok(
    await waitFor(() => /host key mismatch/i.test(manager.state().connections[0]?.lastError || ''), 20000),
    'mismatched host key should be reported',
  )
  const status = manager.state().connections[0]
  assert.match(status.lastError, /host key mismatch/i)
})

test('jump chain connects through an intermediate ssh server', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-jump-'))
  const store = new Store({ dataDir: dir })
  const secrets = { PW: 'target-secret', PW_C1_J1: 'jump-secret' }

  const httpTarget = await startHttpTarget()
  const httpPort = httpTarget.address().port
  const jumpKey = makeHostKey()
  const targetKey = makeHostKey()

  const targetSsh = await startSshServer({ hostKey: targetKey, password: 'target-secret' })
  const targetPort = targetSsh.address().port
  const jumpSsh = await startSshServer({ hostKey: jumpKey, password: 'jump-secret' })
  const jumpPort = jumpSsh.address().port

  const manager = new TunnelManager({
    store,
    tunables: { reconnectBaseDelayMs: 200, reconnectMaxDelayMs: 1000, readyTimeoutMs: 5000 },
    credentials: makeCredentials(secrets),
  })
  manager.start()
  t.after(async () => {
    manager.stop()
    httpTarget.close()
    await closeServer(targetSsh)
    await closeServer(jumpSsh)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  manager.reconcile({
    version: 1,
    connections: [
      {
        id: 'c1',
        name: 'via-jump',
        enabled: true,
        ssh: {
          host: '127.0.0.1',
          port: targetPort,
          user: 'tester',
          auth: { type: 'password', passwordRef: 'PW' },
          jumps: [
            {
              host: '127.0.0.1',
              port: jumpPort,
              user: 'jumpuser',
              auth: { type: 'password', passwordRef: 'PW_C1_J1' },
            },
          ],
        },
      },
    ],
    forwards: [
      { id: 'f1', connectionId: 'c1', type: 'local', localPort: 0, remoteHost: '127.0.0.1', remotePort: httpPort, enabled: true },
    ],
  })

  assert.ok(
    await waitFor(() => manager.state().connections[0]?.phase === 'connected', 20000),
    'jump chain should connect',
  )
  const localForward = manager.state().connections[0].forwards.find((f) => f.id === 'f1')
  assert.ok(localForward.active)
  const response = await fetch(`http://127.0.0.1:${localForward.boundPort}/`, {
    signal: AbortSignal.timeout(6000),
  })
  assert.equal(await response.text(), 'pong')
})
test('resolveDefaultKeyPath prefers ed25519 and returns null when absent', (t) => {
  const sshDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-defkey-unit-'))
  t.after(() => fs.rmSync(sshDir, { recursive: true, force: true }))
  assert.equal(resolveDefaultKeyPath(sshDir), null, 'empty dir → null')
  fs.writeFileSync(path.join(sshDir, 'id_rsa'), 'x')
  assert.equal(resolveDefaultKeyPath(sshDir), path.join(sshDir, 'id_rsa'))
  fs.writeFileSync(path.join(sshDir, 'id_ecdsa'), 'x')
  fs.writeFileSync(path.join(sshDir, 'id_ed25519'), 'x')
  assert.equal(resolveDefaultKeyPath(sshDir), path.join(sshDir, 'id_ed25519'), 'ed25519 wins over rsa/ecdsa')
})

test('onNotification receives error events but not info events', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-notify-unit-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const manager = new TunnelManager({ store: new Store({ dataDir: dir }), tunables: {} })

  const received = []
  const unsubscribe = manager.onNotification((event) => received.push(event))

  manager._pushEvent('error', 'boom', 'conn-1')
  manager._pushEvent('info', 'just info', 'conn-1')
  manager._pushEvent('error', 'boom2', 'conn-2')

  assert.equal(received.length, 2, 'only error-level events are notified')
  assert.equal(received[0].level, 'error')
  assert.equal(received[0].message, 'boom')
  assert.equal(received[0].connectionId, 'conn-1')
  assert.ok(received[0].t > 0, 'event carries a timestamp')
  assert.equal(received[1].message, 'boom2')

  unsubscribe()
  manager._pushEvent('error', 'after-unsub', 'conn-3')
  assert.equal(received.length, 2, 'unsubscribing stops delivery')
})

test('empty keyPath resolves a default identity and connects', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-defkey-'))
  const sshDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-defkey-ssh-'))
  const store = new Store({ dataDir: dir })
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  })
  fs.writeFileSync(path.join(sshDir, 'id_rsa'), privateKey, { mode: 0o600 })

  const sshServer = await startSshServer({ hostKey: makeHostKey(), password: 'secret', acceptPublicKey: true })
  const sshPort = sshServer.address().port

  const manager = new TunnelManager({
    store,
    tunables: { reconnectBaseDelayMs: 200, reconnectMaxDelayMs: 1000, readyTimeoutMs: 5000 },
    credentials: makeCredentials({}),
    sshDir,
  })
  t.after(async () => {
    manager.stop()
    await closeServer(sshServer)
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(sshDir, { recursive: true, force: true })
  })

  const result = await manager.testConnection({
    id: 'ck',
    name: 'default-key',
    ssh: { host: '127.0.0.1', port: sshPort, user: 'tester', auth: { type: 'key' } },
  })
  assert.equal(result.ok, true, `testConnection should succeed with the default key, got: ${result.error || ''}`)
})

test('missing default identities produce a readable error', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-defkey-miss-'))
  const sshDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-defkey-miss-ssh-'))
  const store = new Store({ dataDir: dir })
  const manager = new TunnelManager({
    store,
    tunables: { reconnectBaseDelayMs: 200, reconnectMaxDelayMs: 1000, readyTimeoutMs: 5000 },
    credentials: makeCredentials({}),
    sshDir,
  })
  t.after(() => {
    manager.stop()
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(sshDir, { recursive: true, force: true })
  })

  const result = await manager.testConnection({
    id: 'ck',
    name: 'no-keys',
    ssh: { host: '127.0.0.1', port: 22, user: 'u', auth: { type: 'key' } },
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /未找到可用密钥/, 'error should explain the default-key search in Chinese')
  assert.match(result.error, /id_ed25519/, 'error should list the tried candidates')
})

test('-R remote forward reaches a custom target host end-to-end', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-engine-r-'))
  const store = new Store({ dataDir: dir })
  const credentials = makeCredentials({ PW: 'secret' })

  // The target listens on the IPv6 loopback ONLY: if the engine connected to
  // a hardcoded 127.0.0.1 instead of rule.remoteHost, this would be refused.
  const echoTarget = net.createServer((socket) => {
    socket.on('error', () => {})
    socket.on('data', (data) => socket.write(data))
  })
  try {
    await new Promise((resolve, reject) => {
      echoTarget.once('error', reject)
      echoTarget.listen(0, '::1', () => {
        echoTarget.removeListener('error', reject)
        resolve()
      })
    })
  } catch {
    t.skip('IPv6 loopback unavailable')
    return
  }
  const echoPort = echoTarget.address().port

  // Pick a free port for the remote-side listener.
  const remotePort = await new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })

  const hostKey = makeHostKey()
  const sshServer = await startSshServer({ hostKey, password: 'secret' })
  const sshPort = sshServer.address().port

  const manager = new TunnelManager({
    store,
    tunables: { reconnectBaseDelayMs: 200, reconnectMaxDelayMs: 1000, readyTimeoutMs: 5000 },
    credentials,
  })
  manager.start()
  let connector = null
  t.after(async () => {
    if (connector) connector.destroy()
    await delay(100)
    manager.stop()
    echoTarget.close()
    await closeServer(sshServer)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  manager.reconcile(
    baseConfig(sshPort, {
      forwards: [
        {
          id: 'f-r',
          connectionId: 'c1',
          type: 'remote',
          localPort: echoPort,
          remoteHost: '::1',
          remotePort,
          remoteBindAddr: '127.0.0.1',
          enabled: true,
        },
      ],
    }),
  )

  assert.ok(
    await waitFor(() => manager.state().connections[0]?.phase === 'connected'),
    'connection should reach connected phase',
  )
  assert.ok(
    await waitFor(() => manager.state().connections[0]?.forwards.find((f) => f.id === 'f-r')?.active),
    'remote forward should become active (forwardIn accepted by the server)',
  )

  // Connect to the remote-side listener; the data must reach the ::1 target
  // and come back through the tunnel.
  connector = net.connect(remotePort, '127.0.0.1')
  await new Promise((resolve, reject) => {
    connector.once('connect', resolve)
    connector.once('error', reject)
  })
  const echo = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('echo timeout')), 6000)
    connector.once('data', (data) => {
      clearTimeout(timer)
      resolve(data.toString())
    })
    connector.once('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    connector.write('ping')
  })
  assert.equal(echo, 'ping')
  connector.destroy()
})

test('network drop during handshake rejects cleanly without crashing the process', async (t) => {
  // Regression: when the connection dies before the SSH handshake completes,
  // ssh2 emits 'error' on the client twice — first the socket error, then
  // (from the socket 'close' -> onDone) "Connection lost before handshake".
  // connectStage used to attach its handler with `once`, so the second emit
  // hit a client with no 'error' listener and EventEmitter rethrew it as an
  // uncaught exception that took down the whole host process. The handler must
  // stay attached for the client's whole life and tolerate repeated emits.
  const uncaught = []
  const onUncaught = (err) => uncaught.push(err)
  process.on('uncaughtException', onUncaught)
  t.after(() => process.removeListener('uncaughtException', onUncaught))

  // Plain TCP server that hard-resets each connection right after the client's
  // banner arrives — a stand-in for a network drop mid-handshake. resetAndDestroy
  // sends RST so the client socket sees ECONNRESET ('error') followed by 'close',
  // which is exactly the two-emit pattern that used to crash.
  const rstServer = net.createServer((socket) => {
    socket.on('error', () => {})
    let dropped = false
    const drop = () => {
      if (dropped) return
      dropped = true
      if (typeof socket.resetAndDestroy === 'function') socket.resetAndDestroy()
      else socket.destroy()
    }
    socket.once('data', () => setTimeout(drop, 10))
    socket.once('close', drop)
  })
  await new Promise((resolve) => rstServer.listen(0, '127.0.0.1', resolve))
  const port = rstServer.address().port

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-drop-'))
  const store = new Store({ dataDir: dir })
  t.after(() => {
    try {
      rstServer.close(() => {})
    } catch {
      /* ignore */
    }
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const context = {
    store,
    tunables: { readyTimeoutMs: 5000, keepaliveCountMax: 3, keepaliveIntervalMs: 0 },
    credentials: null,
    overridePassword: 'irrelevant',
    onStageError: () => {},
  }
  const stage = { host: '127.0.0.1', port, user: 'u', auth: { type: 'password' }, label: 'target' }

  let rejected = null
  try {
    await connectStage(context, stage)
  } catch (err) {
    rejected = err
  }
  // Let ssh2's deferred socket 'close' -> onDone emit fire before asserting.
  await delay(400)

  assert.ok(rejected, 'connectStage should reject when the handshake is dropped')
  assert.deepEqual(
    uncaught.map((e) => (e && e.message) || String(e)),
    [],
    'no uncaught exception may escape a handshake-phase drop',
  )
})
