/**
 * Persistence for the tunnel manager: config, host-key pins, and a
 * credentials-file fallback used only when the DSH credentials service
 * is not mounted.
 *
 * Layout (defaults follow @deepseek-ai/dsh-home-paths rules):
 *   <dshHome>/data/tunnel-manager/config.json      (0600)
 *   <dshHome>/data/tunnel-manager/known-hosts.json (0600)
 *   <dshHome>/data/tunnel-manager/secrets.json     (0600, fallback only)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

export function expandTilde(p) {
  const value = String(p ?? '').trim()
  if (value === '~') return os.homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(os.homedir(), value.slice(2))
  }
  return value
}

export function resolveDshHome(explicit) {
  const candidate =
    (explicit && String(explicit).trim()) ||
    (process.env.DSH_HOME || '').trim() ||
    path.join(os.homedir(), '.dsh')
  return expandTilde(candidate)
}

export function defaultConfig() {
  return { version: 1, connections: [], forwards: [] }
}

export function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(4).toString('hex')}`
}

/** Credentials reference name for a connection password (POSIX identifier). */
export function passwordRefFor(connectionId) {
  return (
    'DSH_TUNNEL_PW_' +
    String(connectionId || '')
      .replace(/[^A-Za-z0-9]/g, '_')
      .toUpperCase()
  )
}

const AUTH_TYPES = new Set(['key', 'password', 'agent'])
const FORWARD_TYPES = new Set(['local', 'remote', 'socks'])

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function requireString(value, field, errors) {
  if (typeof value !== 'string' || value.trim() === '') {
    errors.push(`${field}: required non-empty string`)
    return ''
  }
  return value.trim()
}

function requirePort(value, field, errors, { defaultValue } = {}) {
  if (value === undefined || value === null || value === '') {
    if (defaultValue !== undefined) return defaultValue
    errors.push(`${field}: required`)
    return 0
  }
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push(`${field}: must be an integer between 1 and 65535`)
    return 0
  }
  return port
}

function validateAuth(auth, field, errors) {
  if (auth === undefined || auth === null) return { type: 'key' }
  if (!isPlainObject(auth)) {
    errors.push(`${field}: must be an object`)
    return {}
  }
  const type = auth.type === undefined ? 'key' : auth.type
  if (!AUTH_TYPES.has(type)) {
    errors.push(`${field}.type: must be one of key|password|agent`)
  }
  const out = { type }
  if (type === 'key') {
    // Empty keyPath is valid: the engine falls back to the default identities
    // (~/.ssh/id_ed25519 → id_ecdsa → id_rsa) at connect time.
    out.keyPath = typeof auth.keyPath === 'string' ? auth.keyPath.trim() : ''
    if (auth.passphraseRef !== undefined && auth.passphraseRef !== null && auth.passphraseRef !== '') {
      out.passphraseRef = requireString(auth.passphraseRef, `${field}.passphraseRef`, errors)
    }
  } else if (type === 'password') {
    if (auth.passwordRef !== undefined && auth.passwordRef !== null && auth.passwordRef !== '') {
      out.passwordRef = requireString(auth.passwordRef, `${field}.passwordRef`, errors)
    }
  } else if (type === 'agent') {
    if (auth.agentPath !== undefined && auth.agentPath !== null && auth.agentPath !== '') {
      out.agentPath = requireString(auth.agentPath, `${field}.agentPath`, errors)
    }
  }
  return out
}

function validateSshTarget(ssh, field, errors) {
  if (!isPlainObject(ssh)) {
    errors.push(`${field}: required object`)
    return null
  }
  const host = requireString(ssh.host, `${field}.host`, errors)
  if (host && /\s/.test(host)) errors.push(`${field}.host: must not contain whitespace`)
  const port = requirePort(ssh.port, `${field}.port`, errors, { defaultValue: 22 })
  const user = requireString(ssh.user, `${field}.user`, errors)
  const auth = validateAuth(ssh.auth, `${field}.auth`, errors)
  const out = { host, port, user, auth }
  if (ssh.jumps !== undefined) {
    if (!Array.isArray(ssh.jumps)) {
      errors.push(`${field}.jumps: must be an array`)
    } else {
      out.jumps = ssh.jumps.map((jump, index) => {
        const jumpField = `${field}.jumps[${index}]`
        if (!isPlainObject(jump)) {
          errors.push(`${jumpField}: required object`)
          return null
        }
        const jumpHost = requireString(jump.host, `${jumpField}.host`, errors)
        if (jumpHost && /\s/.test(jumpHost)) errors.push(`${jumpField}.host: must not contain whitespace`)
        const jumpPort = requirePort(jump.port, `${jumpField}.port`, errors, { defaultValue: 22 })
        const jumpUser = requireString(jump.user, `${jumpField}.user`, errors)
        const jumpAuth = validateAuth(jump.auth, `${jumpField}.auth`, errors)
        return { host: jumpHost, port: jumpPort, user: jumpUser, auth: jumpAuth }
      })
    }
  }
  return out
}

/**
 * Validate a full config object. Throws Error with a human-readable message
 * listing every problem found. Returns a normalized copy.
 */
export function validateConfig(input) {
  const errors = []
  if (!isPlainObject(input)) throw new Error('config: expected an object')
  const version = input.version === undefined ? 1 : input.version
  if (version !== 1) errors.push(`config.version: unsupported version ${JSON.stringify(version)}`)
  const connectionsIn = Array.isArray(input.connections) ? input.connections : []
  const forwardsIn = Array.isArray(input.forwards) ? input.forwards : []

  const connectionIds = new Set()
  const connections = connectionsIn.map((conn, index) => {
    const field = `connections[${index}]`
    if (!isPlainObject(conn)) {
      errors.push(`${field}: expected an object`)
      return null
    }
    let id = typeof conn.id === 'string' && conn.id.trim() ? conn.id.trim() : ''
    if (!id) id = newId('conn')
    if (connectionIds.has(id)) errors.push(`${field}.id: duplicate connection id ${id}`)
    connectionIds.add(id)
    const name =
      typeof conn.name === 'string' && conn.name.trim()
        ? conn.name.trim()
        : typeof conn.ssh?.host === 'string' && conn.ssh.host.trim()
          ? conn.ssh.host.trim()
          : id
    const enabled = conn.enabled === undefined ? true : Boolean(conn.enabled)
    const ssh = validateSshTarget(conn.ssh, `${field}.ssh`, errors)
    return { id, name, enabled, ssh }
  })

  const forwards = forwardsIn.map((fwd, index) => {
    const field = `forwards[${index}]`
    if (!isPlainObject(fwd)) {
      errors.push(`${field}: expected an object`)
      return null
    }
    let id = typeof fwd.id === 'string' && fwd.id.trim() ? fwd.id.trim() : ''
    if (!id) id = newId('fwd')
    const connectionId = requireString(fwd.connectionId, `${field}.connectionId`, errors)
    if (connectionId && !connectionIds.has(connectionId)) {
      errors.push(`${field}.connectionId: unknown connection ${connectionId}`)
    }
    const type = fwd.type
    if (!FORWARD_TYPES.has(type)) errors.push(`${field}.type: must be one of local|remote|socks`)
    const enabled = fwd.enabled === undefined ? true : Boolean(fwd.enabled)
    const out = { id, connectionId, type, enabled }
    if (type === 'local' || type === 'socks') {
      out.localPort = requirePort(fwd.localPort, `${field}.localPort`, errors)
      if (type === 'local') {
        out.remoteHost =
          typeof fwd.remoteHost === 'string' && fwd.remoteHost.trim()
            ? fwd.remoteHost.trim()
            : '127.0.0.1'
        out.remotePort = requirePort(fwd.remotePort, `${field}.remotePort`, errors)
      }
    } else if (type === 'remote') {
      out.localPort = requirePort(fwd.localPort, `${field}.localPort`, errors)
      out.remotePort = requirePort(fwd.remotePort, `${field}.remotePort`, errors)
      out.remoteBindAddr =
        typeof fwd.remoteBindAddr === 'string' && fwd.remoteBindAddr.trim()
          ? fwd.remoteBindAddr.trim()
          : '127.0.0.1'
      out.remoteHost =
        typeof fwd.remoteHost === 'string' && fwd.remoteHost.trim()
          ? fwd.remoteHost.trim()
          : '127.0.0.1'
    }
    return out
  })

  // Local listen ports (local + socks) bind process-wide on 127.0.0.1.
  const listenPorts = new Map()
  for (const fwd of forwards) {
    if (!fwd || (fwd.type !== 'local' && fwd.type !== 'socks')) continue
    const existing = listenPorts.get(fwd.localPort)
    if (existing) {
      errors.push(
        `forwards: local port ${fwd.localPort} is used by both ${existing} and ${fwd.id}`,
      )
    } else {
      listenPorts.set(fwd.localPort, fwd.id)
    }
  }
  // Remote binds must be unique per connection.
  const remoteBinds = new Map()
  for (const fwd of forwards) {
    if (!fwd || fwd.type !== 'remote') continue
    const key = `${fwd.connectionId}|${fwd.remoteBindAddr}:${fwd.remotePort}`
    if (remoteBinds.has(key)) {
      errors.push(`forwards: remote bind ${fwd.remoteBindAddr}:${fwd.remotePort} duplicated on connection ${fwd.connectionId}`)
    } else {
      remoteBinds.set(key, fwd.id)
    }
  }

  if (errors.length) throw new Error(errors.join('; '))
  return {
    version: 1,
    connections: connections.filter(Boolean),
    forwards: forwards.filter(Boolean),
  }
}

/** Tolerant read used at startup: fills defaults, keeps unknown fields out. */
export function normalizeConfig(parsed) {
  if (!isPlainObject(parsed)) return defaultConfig()
  const connections = Array.isArray(parsed.connections) ? parsed.connections : []
  const forwards = Array.isArray(parsed.forwards) ? parsed.forwards : []
  return {
    version: 1,
    connections: connections.filter(isPlainObject).map((conn) => ({
      id: typeof conn.id === 'string' && conn.id ? conn.id : newId('conn'),
      name: typeof conn.name === 'string' && conn.name ? conn.name : (conn.ssh?.host || conn.id || 'connection'),
      enabled: conn.enabled === undefined ? true : Boolean(conn.enabled),
      ssh: isPlainObject(conn.ssh) ? conn.ssh : {},
    })),
    forwards: forwards.filter(isPlainObject).map((fwd) => ({
      ...fwd,
      id: typeof fwd.id === 'string' && fwd.id ? fwd.id : newId('fwd'),
      connectionId: typeof fwd.connectionId === 'string' ? fwd.connectionId : '',
      type: fwd.type,
      enabled: fwd.enabled === undefined ? true : Boolean(fwd.enabled),
    })),
  }
}

export class Store {
  constructor({ dataDir } = {}) {
    this.dir =
      dataDir && String(dataDir).trim()
        ? expandTilde(String(dataDir).trim())
        : path.join(resolveDshHome(), 'data', 'tunnel-manager')
    this.configFile = path.join(this.dir, 'config.json')
    this.knownHostsFile = path.join(this.dir, 'known-hosts.json')
    this.secretsFile = path.join(this.dir, 'secrets.json')
    this.lastLoadError = ''
    this._knownHosts = null
  }

  ensureDir() {
    fs.mkdirSync(this.dir, { recursive: true })
    try {
      fs.chmodSync(this.dir, 0o700)
    } catch {
      /* best effort */
    }
  }

  _readJson(file) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (err) {
      if (err && err.code === 'ENOENT') return undefined
      throw err
    }
  }

  _writeJsonAtomic(file, value) {
    this.ensureDir()
    const tmp = `${file}.tmp-${process.pid}`
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
    fs.renameSync(tmp, file)
    try {
      fs.chmodSync(file, 0o600)
    } catch {
      /* best effort */
    }
  }

  loadConfig() {
    let raw
    try {
      raw = fs.readFileSync(this.configFile, 'utf8')
    } catch (err) {
      if (err && err.code === 'ENOENT') return defaultConfig()
      throw err
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      const backup = `${this.configFile}.corrupt-${Date.now()}`
      try {
        fs.renameSync(this.configFile, backup)
      } catch {
        /* ignore */
      }
      this.lastLoadError = `config.json was corrupt and has been moved to ${backup}`
      return defaultConfig()
    }
    return normalizeConfig(parsed)
  }

  saveConfig(config) {
    const normalized = validateConfig(config)
    this._writeJsonAtomic(this.configFile, normalized)
    this.lastLoadError = ''
    return normalized
  }

  // ---- host key pinning ----

  loadKnownHosts() {
    if (this._knownHosts) return this._knownHosts
    let parsed
    try {
      parsed = this._readJson(this.knownHostsFile)
    } catch {
      parsed = undefined
    }
    this._knownHosts = isPlainObject(parsed) ? parsed : {}
    return this._knownHosts
  }

  _hostKey(host, port) {
    return `${host}:${port || 22}`
  }

  lookupHostKey(host, port) {
    return this.loadKnownHosts()[this._hostKey(host, port)] || ''
  }

  pinHostKey(host, port, fingerprint) {
    const hosts = this.loadKnownHosts()
    const key = this._hostKey(host, port)
    if (hosts[key] === fingerprint) return false
    hosts[key] = fingerprint
    this._writeJsonAtomic(this.knownHostsFile, hosts)
    return true
  }

  // ---- secrets fallback (only when the credentials service is absent) ----

  _readSecrets() {
    let parsed
    try {
      parsed = this._readJson(this.secretsFile)
    } catch {
      parsed = undefined
    }
    return isPlainObject(parsed) ? parsed : {}
  }

  readSecret(ref) {
    const value = this._readSecrets()[ref]
    return typeof value === 'string' && value ? value : undefined
  }

  hasSecret(ref) {
    return Boolean(this.readSecret(ref))
  }

  writeSecret(ref, value) {
    const secrets = this._readSecrets()
    secrets[ref] = String(value)
    this._writeJsonAtomic(this.secretsFile, secrets)
  }

  deleteSecret(ref) {
    const secrets = this._readSecrets()
    if (!(ref in secrets)) return false
    delete secrets[ref]
    this._writeJsonAtomic(this.secretsFile, secrets)
    return true
  }
}