/**
 * Tunnel engine: one ssh2 connection per SSH connection definition, with
 * N forward rules (-L local, -R remote, SOCKS5) multiplexed as channels on
 * that connection, optional jump chains, host-key pinning, and infinite
 * exponential-backoff reconnect.
 *
 * The engine is deliberately free of DSH runtime dependencies so it can be
 * unit-tested in-process; the DSH-facing half lives in index.js.
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import ssh2 from 'ssh2'
import { createSocks5Server } from './socks5.js'
import { describeError, pipeBoth, tryDestroy } from './util.js'
import { expandTilde, passwordRefFor } from './store.js'

const { Client } = ssh2

const DEFAULT_TUNABLES = {
  keepaliveIntervalMs: 30000,
  keepaliveCountMax: 3,
  readyTimeoutMs: 20000,
  reconnectBaseDelayMs: 1000,
  reconnectMaxDelayMs: 30000,
}

function destroyClients(clients) {
  for (const client of clients) {
    try {
      client.destroy()
    } catch {
      /* already gone */
    }
  }
}

function forwardOutStream(client, host, port) {
  return new Promise((resolve, reject) => {
    client.forwardOut('127.0.0.1', 0, host, port, (err, stream) => {
      if (err || !stream) reject(err || new Error('forwardOut failed'))
      else {
        // The stream becomes `sock` for the next stage, but ssh2 only attaches
        // its own error handler once connect() runs. Guard the gap so a channel
        // error in between cannot surface as an uncaught exception; a dead
        // channel makes the next stage's connect fail, which is the real path.
        stream.on('error', () => {})
        resolve(stream)
      }
    })
  })
}

async function resolveSecret(ref, { credentials, store }) {
  if (credentials) return credentials.resolve(ref)
  return store.readSecret(ref)
}

/** Default identity names tried (in order) when a key auth has no keyPath. */
export const DEFAULT_KEY_NAMES = ['id_ed25519', 'id_ecdsa', 'id_rsa']

/**
 * First existing default identity file in `sshDir`, or null when none exists.
 * Exported for tests; production callers go through resolveAuth.
 */
export function resolveDefaultKeyPath(sshDir) {
  for (const name of DEFAULT_KEY_NAMES) {
    const candidate = path.join(sshDir, name)
    try {
      if (fs.statSync(candidate).isFile()) return candidate
    } catch {
      /* not present / not readable — try the next name */
    }
  }
  return null
}

async function resolveAuth(stage, context) {
  const auth = stage.auth || {}
  const type = auth.type || 'key'
  if (type === 'key') {
    let keyPath
    if (auth.keyPath) {
      keyPath = expandTilde(auth.keyPath)
    } else {
      // Empty key path: fall back to the usual default identities.
      const sshDir = context.sshDir || path.join(os.homedir(), '.ssh')
      const resolved = resolveDefaultKeyPath(sshDir)
      if (!resolved) {
        const shown = DEFAULT_KEY_NAMES.map((name) => `~/.ssh/${name}`).join('、')
        throw new Error(
          `未找到可用密钥：密钥路径留空时会依次尝试 ${shown}，但均不存在。` +
            '请运行 ssh-keygen -t ed25519 生成密钥，或在表单中填写具体的密钥路径。',
        )
      }
      keyPath = resolved
    }
    let privateKey
    try {
      privateKey = fs.readFileSync(keyPath)
    } catch (err) {
      throw new Error(
        `无法读取密钥文件 ${keyPath}：${err.message}。请检查路径是否存在、是否可读（支持 ~ 开头的路径）。`,
      )
    }
    const out = { privateKey }
    if (auth.passphraseRef) {
      const passphrase = await resolveSecret(auth.passphraseRef, context)
      if (passphrase) out.passphrase = passphrase
    }
    return out
  }
  if (type === 'password') {
    if (context.overridePassword && stage.label === 'target') {
      return { password: context.overridePassword }
    }
    const ref = auth.passwordRef || stage.defaultPasswordRef
    if (!ref) throw new Error('password auth requires a passwordRef')
    const password = await resolveSecret(ref, context)
    if (!password) throw new Error(`no password stored for ${ref}; set it in the tunnel settings`)
    return { password }
  }
  if (type === 'agent') {
    const agentPath = auth.agentPath || process.env.SSH_AUTH_SOCK || ''
    if (!agentPath) throw new Error('SSH agent unavailable (SSH_AUTH_SOCK not set)')
    return { agent: agentPath }
  }
  throw new Error(`unknown auth type: ${type}`)
}

function makeHostVerifier(store, stage, onError) {
  const host = stage.host
  const port = stage.port || 22
  return (fingerprint) => {
    const pinned = store.lookupHostKey(host, port)
    if (pinned) {
      if (pinned === fingerprint) return true
      onError(`host key mismatch for ${host}:${port} (pinned ${pinned.slice(0, 23)}…, offered ${String(fingerprint).slice(0, 23)}…)`)
      return false
    }
    store.pinHostKey(host, port, fingerprint)
    return true
  }
}

/**
 * Connect one stage of a jump chain. `sock` is an established duplex stream
 * (a forwardOut channel of the previous stage); without it a fresh TCP
 * connection is made. Resolves with a ready ssh2 Client.
 */
export function connectStage(context, stage, sock) {
  const { store, tunables } = context
  return new Promise((resolve, reject) => {
    const client = new Client()
    let settled = false
    const fail = (err) => {
      if (settled) return
      settled = true
      tryDestroy(client)
      reject(err)
    }
    // Persistent (not `once`): when the connection dies mid-handshake ssh2 can
    // emit 'error' more than once — the socket error first, then "Connection
    // lost before handshake" from the socket-close handler. A `once` listener
    // is gone by the second emit, and emitting 'error' with no listener makes
    // EventEmitter throw an uncaught exception that crashes the whole host.
    // `fail` is idempotent (guarded by `settled`), so keeping it attached for
    // the client's whole life is safe and also covers the window after 'ready'
    // but before _attachDropHandler adds its own handler.
    client.on('error', fail)
    client.once('close', () => fail(new Error('connection closed before ready')))
    client.once('ready', () => {
      if (settled) return
      settled = true
      resolve(client)
    })
    resolveAuth(stage, context)
      .then((auth) => {
        if (settled) return
        const cfg = {
          host: stage.host,
          port: stage.port || 22,
          username: stage.user,
          readyTimeout: tunables.readyTimeoutMs,
          keepaliveCountMax: tunables.keepaliveCountMax,
          hostHash: 'sha256',
          hostVerifier: makeHostVerifier(store, stage, (message) => {
            if (context.onStageError) context.onStageError(message)
          }),
          ...auth,
        }
        if (tunables.keepaliveIntervalMs > 0) cfg.keepaliveInterval = tunables.keepaliveIntervalMs
        if (sock) cfg.sock = sock
        client.connect(cfg)
      })
      .catch(fail)
  })
}

/** Ordered stage list: jumps first (nearest to local), target last. */
export function buildStages(conn) {
  const ssh = conn.ssh || {}
  const jumps = Array.isArray(ssh.jumps) ? ssh.jumps : []
  const stages = []
  jumps.forEach((jump, index) => {
    const auth = { ...(jump.auth || {}) }
    if ((auth.type || 'key') === 'password' && !auth.passwordRef) {
      auth.passwordRef = passwordRefFor(`${conn.id}_j${index + 1}`)
    }
    stages.push({
      host: jump.host,
      port: jump.port || 22,
      user: jump.user,
      auth,
      label: `jump${index + 1}`,
    })
  })
  const auth = { ...(ssh.auth || {}) }
  if ((auth.type || 'key') === 'password' && !auth.passwordRef) {
    auth.passwordRef = passwordRefFor(conn.id)
  }
  stages.push({ host: ssh.host, port: ssh.port || 22, user: ssh.user, auth, label: 'target' })
  return stages
}

export function describeTarget(conn) {
  const ssh = conn.ssh || {}
  const jumps = Array.isArray(ssh.jumps) ? ssh.jumps : []
  const via = jumps.length ? ` via ${jumps.map((j) => j.host).join(' → ')}` : ''
  return `${ssh.user || '?'}@${ssh.host || '?'}:${ssh.port || 22}${via}`
}

function signatureOf(conn, forwards) {
  return JSON.stringify([conn, forwards])
}

class ConnectionRunner {
  constructor(manager, conn, forwards) {
    this.manager = manager
    this.conn = conn
    this.forwards = forwards
    this.signature = signatureOf(conn, forwards)
    this.desired = false
    this.phase = 'stopped'
    this.lastError = ''
    this.lastErrorAt = 0
    this.attempts = 0
    this.connectedAt = 0
    this.forwardStatus = new Map()
    this._clients = []
    this._finalClient = null
    this._listeners = new Map()
    this._listenerSockets = new Map()
    this._reconnectTimer = null
    this._intentional = false
    this._generation = 0
    this._pendingHostKeyError = ''
  }

  _context() {
    return {
      store: this.manager.store,
      tunables: this.manager.tunables,
      credentials: this.manager.credentials,
      sshDir: this.manager.sshDir || undefined,
      onStageError: (message) => {
        this._pendingHostKeyError = message
      },
    }
  }

  matches(conn, forwards) {
    return this.signature === signatureOf(conn, forwards)
  }

  setDesired(desired) {
    this.desired = Boolean(desired)
    this._intentional = false
    if (this.desired) {
      if (this.phase === 'stopped' || this.phase === 'error') this._connect()
    } else {
      this.stop('disabled')
    }
  }

  stop(reason) {
    this._intentional = true
    this.desired = false
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer)
      this._reconnectTimer = null
    }
    this._generation += 1
    this._teardownTransports()
    this._closeListeners()
    this.phase = 'stopped'
    this.attempts = 0
    this._pushEvent('info', `stopped (${reason})`)
    this._emit()
  }

  async _connect() {
    if (this._intentional || this.manager.stopped) return
    const generation = ++this._generation
    this.phase = this.attempts > 0 ? 'reconnecting' : 'connecting'
    this.lastError = ''
    this._pendingHostKeyError = ''
    this._emit()
    const clients = []
    try {
      const stages = buildStages(this.conn)
      let prevStream = null
      for (let i = 0; i < stages.length; i += 1) {
        const stage = stages[i]
        const client = await connectStage(this._context(), stage, prevStream)
        clients.push(client)
        if (i < stages.length - 1) {
          const next = stages[i + 1]
          prevStream = await forwardOutStream(client, next.host, next.port || 22)
        }
      }
      if (generation !== this._generation || this._intentional || this.manager.stopped) {
        destroyClients(clients)
        return
      }
      this._clients = clients
      this._finalClient = clients[clients.length - 1]
      for (const client of clients) this._attachDropHandler(client, generation)
      this._setupForwards()
      this.phase = 'connected'
      this.attempts = 0
      this.connectedAt = Date.now()
      this._pushEvent('info', `connected to ${describeTarget(this.conn)}`)
      this._emit()
    } catch (err) {
      destroyClients(clients)
      if (generation !== this._generation || this._intentional || this.manager.stopped) return
      this._teardownTransports()
      this.lastError = this._pendingHostKeyError || describeError(err)
      this._pendingHostKeyError = ''
      this.lastErrorAt = Date.now()
      this.phase = 'error'
      this._pushEvent('error', `${describeTarget(this.conn)}: ${this.lastError}`)
      this._emit()
      if (this.desired && !this.manager.stopped) this._scheduleReconnect()
    }
  }

  _attachDropHandler(client, generation) {
    const onDrop = (reason) => {
      if (generation !== this._generation || this._intentional) return
      this._onDrop(reason)
    }
    client.on('close', () => onDrop('connection closed by remote'))
    client.on('error', (err) => onDrop(describeError(err)))
  }

  _onDrop(reason) {
    if (this._intentional || this.manager.stopped) return
    if (this._reconnectTimer) return
    this._teardownTransports()
    this.lastError = reason
    this.lastErrorAt = Date.now()
    this._pushEvent('error', `${describeTarget(this.conn)} dropped: ${reason}`)
    if (this.desired) {
      this._scheduleReconnect()
    } else {
      this.phase = 'stopped'
      this._emit()
    }
  }

  _scheduleReconnect() {
    const tunables = this.manager.tunables
    const delay = Math.min(
      tunables.reconnectBaseDelayMs * 2 ** Math.min(this.attempts, 12),
      tunables.reconnectMaxDelayMs,
    )
    this.attempts += 1
    this.phase = 'reconnecting'
    this._pushEvent('info', `reconnecting in ${Math.round(delay / 1000)}s (attempt ${this.attempts})`)
    this._emit()
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null
      this._connect()
    }, delay)
  }

  _teardownTransports() {
    destroyClients(this._clients)
    this._clients = []
    this._finalClient = null
  }

  _closeListeners() {
    for (const server of this._listeners.values()) {
      try {
        server.close()
      } catch {
        /* ignore */
      }
    }
    for (const sockets of this._listenerSockets.values()) {
      for (const socket of sockets) tryDestroy(socket)
    }
    this._listeners.clear()
    this._listenerSockets.clear()
  }

  _setupForwards() {
    for (const rule of this.forwards) {
      if (rule.enabled === false) {
        this.forwardStatus.set(rule.id, { active: false, error: 'disabled' })
        continue
      }
      try {
        if (rule.type === 'local') this._setupLocal(rule)
        else if (rule.type === 'remote') this._setupRemote(rule, this._finalClient)
        else if (rule.type === 'socks') this._setupSocks(rule)
        else this.forwardStatus.set(rule.id, { active: false, error: `unknown type ${rule.type}` })
      } catch (err) {
        this.forwardStatus.set(rule.id, { active: false, error: describeError(err) })
      }
    }
  }

  _trackSockets(ruleId, server) {
    const sockets = new Set()
    this._listenerSockets.set(ruleId, sockets)
    server.on('connection', (socket) => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
      socket.on('error', () => tryDestroy(socket))
    })
  }

  _setupLocal(rule) {
    if (this._listeners.has(rule.id)) return
    const server = net.createServer()
    this._trackSockets(rule.id, server)
    server.on('error', (err) => {
      this.forwardStatus.set(rule.id, { active: false, error: describeError(err) })
      this._pushEvent('error', `local forward 127.0.0.1:${rule.localPort} failed: ${describeError(err)}`)
      this._listeners.delete(rule.id)
    })
    server.on('connection', (socket) => {
      const client = this._finalClient
      if (!client || this.phase !== 'connected') {
        tryDestroy(socket)
        return
      }
      client.forwardOut('127.0.0.1', 0, rule.remoteHost, rule.remotePort, (err, channel) => {
        if (err || !channel) {
          this._pushEvent('error', `forward to ${rule.remoteHost}:${rule.remotePort} failed: ${describeError(err || new Error('no channel'))}`)
          tryDestroy(socket)
          return
        }
        pipeBoth(socket, channel)
      })
    })
    server.listen(rule.localPort, '127.0.0.1', () => {
      const address = server.address()
      this.forwardStatus.set(rule.id, { active: true, error: '', boundPort: address && address.port })
    })
    this._listeners.set(rule.id, server)
  }

  _setupRemote(rule, client) {
    const bindAddr = rule.remoteBindAddr || '127.0.0.1'
    const targetHost = rule.remoteHost || '127.0.0.1'
    client.forwardIn(bindAddr, rule.remotePort, (err) => {
      if (err) {
        this.forwardStatus.set(rule.id, { active: false, error: describeError(err) })
        this._pushEvent('error', `remote forward ${bindAddr}:${rule.remotePort} failed: ${describeError(err)}`)
        return
      }
      this.forwardStatus.set(rule.id, { active: true, error: '' })
    })
    client.on('tcp connection', (info, accept, reject) => {
      if (!info || info.destPort !== rule.remotePort) return
      const local = net.connect({ host: targetHost, port: rule.localPort })
      local.once('connect', () => {
        try {
          const upstream = accept()
          pipeBoth(local, upstream)
        } catch {
          try {
            reject()
          } catch {
            /* ignore */
          }
          tryDestroy(local)
        }
      })
      let localFailed = false
      // Persistent + guarded, same reason as connectStage: a second 'error'
      // emit must not hit a listener-less socket and crash the host.
      local.on('error', (err) => {
        if (localFailed) return
        localFailed = true
        this._pushEvent('error', `remote forward target ${targetHost}:${rule.localPort} unreachable: ${describeError(err)}`)
        try {
          reject()
        } catch {
          /* ignore */
        }
        tryDestroy(local)
      })
    })
  }

  _setupSocks(rule) {
    if (this._listeners.has(rule.id)) return
    const server = createSocks5Server({
      onConnect: (targetHost, targetPort) =>
        new Promise((resolve, reject) => {
          const client = this._finalClient
          if (!client || this.phase !== 'connected') {
            reject(new Error('SSH connection is not ready'))
            return
          }
          client.forwardOut('127.0.0.1', 0, targetHost, targetPort, (err, channel) => {
            if (err || !channel) reject(err || new Error('forward failed'))
            else {
              // The SOCKS server pipes this channel via pipeBoth, which attaches
              // its own error handler; guard the handoff gap so a channel error
              // before then cannot surface as an uncaught exception.
              channel.on('error', () => {})
              resolve(channel)
            }
          })
        }),
    })
    this._trackSockets(rule.id, server)
    server.on('error', (err) => {
      this.forwardStatus.set(rule.id, { active: false, error: describeError(err) })
      this._pushEvent('error', `SOCKS listener 127.0.0.1:${rule.localPort} failed: ${describeError(err)}`)
      this._listeners.delete(rule.id)
    })
    server.listen(rule.localPort, '127.0.0.1', () => {
      const address = server.address()
      this.forwardStatus.set(rule.id, { active: true, error: '', boundPort: address && address.port })
    })
    this._listeners.set(rule.id, server)
  }

  _pushEvent(level, message) {
    this.manager._pushEvent(level, message, this.conn.id)
  }

  _emit() {
    this.manager._emit()
  }

  status() {
    return {
      id: this.conn.id,
      name: this.conn.name,
      enabled: this.conn.enabled !== false,
      desired: this.desired,
      phase: this.phase,
      lastError: this.lastError,
      lastErrorAt: this.lastErrorAt,
      attempts: this.attempts,
      connectedAt: this.connectedAt,
      target: describeTarget(this.conn),
      jumpCount: Array.isArray(this.conn.ssh?.jumps) ? this.conn.ssh.jumps.length : 0,
      forwards: this.forwards.map((rule) => ({
        id: rule.id,
        ...(this.forwardStatus.get(rule.id) || { active: false, error: '' }),
      })),
    }
  }
}

export class TunnelManager {
  constructor({ store, tunables = {}, credentials = null, sshDir = '' }) {
    this.store = store
    this.tunables = { ...DEFAULT_TUNABLES, ...tunables }
    this.credentials = credentials
    this.sshDir = sshDir
    this.listeners = new Set()
    // Subscribers for error-level events, pushed live to the client (via the
    // SSE /events route) so it can surface a toast without polling. Separate
    // from `listeners` (onChange), which fires on every state change.
    this._notificationListeners = new Set()
    this.runners = new Map()
    this.events = []
    this.stopped = true
  }

  _pushEvent(level, message, connectionId) {
    const event = { t: Date.now(), level, message, connectionId: connectionId || '' }
    this.events.unshift(event)
    if (this.events.length > 100) this.events.length = 100
    this._emit()
    if (level === 'error') {
      for (const listener of this._notificationListeners) {
        try {
          listener(event)
        } catch {
          /* ignore */
        }
      }
    }
  }

  _emit() {
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        /* ignore */
      }
    }
  }

  onChange(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /**
   * Subscribe to error-level events (connection drops, connect failures,
   * forward failures). Returns an unsubscribe function. Used by the host's
   * SSE route to push live notifications to the client.
   */
  onNotification(listener) {
    this._notificationListeners.add(listener)
    return () => this._notificationListeners.delete(listener)
  }

  start() {
    this.stopped = false
    this.reconcile(this.store.loadConfig())
  }

  stop() {
    this.stopped = true
    for (const runner of this.runners.values()) runner.stop('manager-stop')
    this.runners.clear()
  }

  reconcile(config) {
    const seen = new Set()
    for (const conn of config.connections || []) {
      seen.add(conn.id)
      const forwards = (config.forwards || []).filter((fwd) => fwd.connectionId === conn.id)
      const existing = this.runners.get(conn.id)
      if (existing) {
        if (existing.matches(conn, forwards)) {
          existing.setDesired(conn.enabled !== false)
          continue
        }
        existing.stop('config-changed')
        this.runners.delete(conn.id)
      }
      const runner = new ConnectionRunner(this, conn, forwards)
      this.runners.set(conn.id, runner)
      runner.setDesired(conn.enabled !== false)
    }
    for (const [id, runner] of [...this.runners]) {
      if (!seen.has(id)) {
        runner.stop('removed')
        this.runners.delete(id)
      }
    }
  }

  control(connectionId, action) {
    const runner = this.runners.get(connectionId)
    if (!runner) throw new Error(`unknown connection: ${connectionId}`)
    if (action === 'start') runner.setDesired(true)
    else if (action === 'stop') runner.setDesired(false)
    else if (action === 'restart') {
      runner.stop('restart')
      runner.setDesired(true)
    } else throw new Error(`unknown action: ${action}`)
  }

  /** Transient connect for the "test connection" button; never keeps state. */
  async testConnection(connSpec, options = {}) {
    if (!connSpec || typeof connSpec !== 'object') throw new Error('connection required')
    const stages = buildStages(connSpec)
    const context = {
      store: this.store,
      tunables: this.tunables,
      credentials: this.credentials,
      sshDir: this.sshDir || undefined,
      overridePassword: options.password,
      onStageError: () => {},
    }
    const clients = []
    let pendingHostKeyError = ''
    context.onStageError = (message) => {
      pendingHostKeyError = message
    }
    try {
      let prevStream = null
      for (let i = 0; i < stages.length; i += 1) {
        const stage = stages[i]
        const client = await connectStage(context, stage, prevStream)
        clients.push(client)
        if (i < stages.length - 1) {
          const next = stages[i + 1]
          prevStream = await forwardOutStream(client, next.host, next.port || 22)
        }
      }
      const finalStage = stages[stages.length - 1]
      return {
        ok: true,
        message: `Connected to ${describeTarget(connSpec)}`,
        fingerprint: this.store.lookupHostKey(finalStage.host, finalStage.port || 22),
      }
    } catch (err) {
      return { ok: false, error: pendingHostKeyError || describeError(err) }
    } finally {
      destroyClients(clients)
    }
  }

  state() {
    const connections = []
    for (const runner of this.runners.values()) connections.push(runner.status())
    return { connections, events: this.events }
  }
}
