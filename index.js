/**
 * dsh-ssh-tunnel-manager — host half.
 *
 * Owns the tunnel engine lifecycle (start with the profile, stop on unload),
 * persists tunnel definitions under $DSH_HOME/data/tunnel-manager, stores
 * passwords through the DSH credentials service (0600 file fallback), and
 * exposes a loopback-only JSON API for the settings UI.
 */
import schema from '@deepseek-ai/schemastery'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Store, validateConfig, passwordRefFor } from './lib/store.js'
import { TunnelManager } from './lib/engine.js'
import { importSshConfig } from './lib/ssh-config.js'

export const inject = ['webServer']

export const Config = schema.object({
  keepaliveIntervalMs: schema.natural().min(0).max(3_600_000).default(30_000),
  keepaliveCountMax: schema.natural().min(0).max(100).default(3),
  readyTimeoutMs: schema.natural().min(1_000).max(600_000).default(20_000),
  reconnectBaseDelayMs: schema.natural().min(100).max(60_000).default(1_000),
  reconnectMaxDelayMs: schema.natural().min(1_000).max(600_000).default(30_000),
  dataDir: schema.string().default(''),
})

const API_PREFIX = '/api/ssh-tunnel-manager'
const TRUSTED_HEADER = 'x-dsh-ssh-tunnel-manager'
const MAX_BODY_BYTES = 256 * 1024

function headerValue(request, name) {
  const value = request.headers?.[name]
  return Array.isArray(value) ? value[0] : value
}

function isLoopbackAddress(value) {
  const address = String(value || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
  return (
    address === 'localhost' ||
    address === '::1' ||
    address.startsWith('127.') ||
    address.startsWith('::ffff:127.')
  )
}

/**
 * Mutation guard in the spirit of the installed reference plugins: the
 * webserver may be reachable beyond loopback, so every route checks the
 * peer address, and state-changing routes additionally require a custom
 * header (a cross-origin page cannot set it without a CORS preflight the
 * server never answers).
 */
function isTrustedLocalRequest(request) {
  if (!isLoopbackAddress(request.socket?.remoteAddress)) return false
  return headerValue(request, TRUSTED_HEADER) === '1'
}

function sendJson(response, code, body) {
  response.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(body))
}

async function readJsonBody(request) {
  const chunks = []
  let total = 0
  for await (const chunk of request) {
    total += chunk.length
    if (total > MAX_BODY_BYTES) throw new Error('request body too large')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text.trim()) return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('invalid JSON body')
  }
}

function makeCredentialsAdapter(ctx, store) {
  const service = ctx.get('credentials')
  if (!service) return null
  return {
    async resolve(ref) {
      const hit = await service.resolve(credentialRef(ref))
      return hit?.value
    },
    async set(ref, value) {
      await service.set(credentialRef(ref), value)
    },
    async unset(ref) {
      await service.unset(credentialRef(ref))
    },
    async describe(ref) {
      return service.describe(credentialRef(ref))
    },
  }
}

export function apply(ctx, config) {
  const store = new Store({ dataDir: config.dataDir })
  const credentials = makeCredentialsAdapter(ctx, store)
  const manager = new TunnelManager({ store, tunables: config, credentials })

  if (store.lastLoadError) {
    // Surfaced again through the state route; logged here for diagnostics.
    console.warn(`[dsh-ssh-tunnel-manager] ${store.lastLoadError}`)
  }

  ctx.effect(() => {
    manager.start()
    return () => manager.stop()
  }, 'tunnel-manager:lifecycle')

  const passwordRefOf = (conn) => conn?.ssh?.auth?.passwordRef || passwordRefFor(conn?.id || '')

  async function credentialConfigured(ref) {
    if (!ref) return false
    try {
      if (credentials) {
        const info = await credentials.describe(ref)
        return Boolean(info?.configured)
      }
      return store.hasSecret(ref)
    } catch {
      return false
    }
  }

  const routeDisposers = []
  const register = (path, handler) => {
    const wrapped = async (request, response) => {
      try {
        if (!isTrustedLocalRequest(request)) {
          sendJson(response, 403, { ok: false, error: 'forbidden: loopback clients only' })
          return
        }
        await handler(request, response)
      } catch (err) {
        try {
          sendJson(response, 500, { ok: false, error: err?.message || String(err) })
        } catch {
          /* response already gone */
        }
      }
    }
    routeDisposers.push(ctx.webServer.register({ kind: 'exact', path, handler: wrapped }))
  }

  ctx.effect(
    () => () => {
      for (const dispose of routeDisposers.splice(0).reverse()) {
        try {
          dispose()
        } catch {
          /* ignore */
        }
      }
    },
    'tunnel-manager:routes',
  )

  register(`${API_PREFIX}/state`, async (request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      sendJson(response, 405, { ok: false, error: 'method not allowed' })
      return
    }
    const configSnapshot = store.loadConfig()
    const status = manager.state()
    const passwords = {}
    for (const conn of configSnapshot.connections) {
      const jumps = Array.isArray(conn.ssh?.jumps) ? conn.ssh.jumps : []
      const jumpStatus = []
      for (let i = 0; i < jumps.length; i += 1) {
        jumpStatus.push(await credentialConfigured(passwordRefFor(`${conn.id}_j${i + 1}`)))
      }
      passwords[conn.id] = { main: await credentialConfigured(passwordRefOf(conn)), jumps: jumpStatus }
    }
    sendJson(response, 200, {
      ok: true,
      config: configSnapshot,
      status,
      passwords,
      dataDir: store.dir,
      loadError: store.lastLoadError || '',
    })
  })

  // Server-Sent Events: push error-level engine notifications (connection
  // drops, connect/forward failures) to the client so it can surface a toast
  // without polling. The route handler owns the response (the webserver does
  // not end it after the handler resolves), so we keep it open and stream SSE
  // frames. Auth is the same loopback + trusted-header check as every other
  // route; the client reaches it with fetch() (which can set the header), not
  // EventSource (which cannot).
  register(`${API_PREFIX}/events`, (request, response) => {
    if (request.method !== 'GET') {
      sendJson(response, 405, { ok: false, error: 'method not allowed' })
      return undefined
    }
    return new Promise((resolve) => {
      let closed = false
      let unsubscribe = () => {}
      let heartbeat = null
      const cleanup = () => {
        if (closed) return
        closed = true
        if (heartbeat) clearInterval(heartbeat)
        unsubscribe()
        try {
          response.end()
        } catch {
          /* socket already gone */
        }
        resolve()
      }
      response.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      response.write('retry: 5000\n\n')
      response.write(': connected\n\n')
      unsubscribe = manager.onNotification((event) => {
        if (closed) return
        try {
          response.write(`data: ${JSON.stringify(event)}\n\n`)
        } catch {
          cleanup()
        }
      })
      heartbeat = setInterval(() => {
        if (closed) return
        try {
          response.write(': ping\n\n')
        } catch {
          cleanup()
        }
      }, 20000)
      response.on('close', cleanup)
      request.on('error', cleanup)
    })
  })

  register(`${API_PREFIX}/save`, async (request, response) => {
    if (request.method !== 'POST') {
      sendJson(response, 405, { ok: false, error: 'method not allowed' })
      return
    }
    const body = await readJsonBody(request)
    let saved
    try {
      saved = store.saveConfig(body.config)
    } catch (err) {
      sendJson(response, 400, { ok: false, error: err?.message || String(err) })
      return
    }
    manager.reconcile(saved)
    sendJson(response, 200, { ok: true, config: saved })
  })

  register(`${API_PREFIX}/control`, async (request, response) => {
    if (request.method !== 'POST') {
      sendJson(response, 405, { ok: false, error: 'method not allowed' })
      return
    }
    const body = await readJsonBody(request)
    try {
      manager.control(body.connectionId, body.action)
    } catch (err) {
      sendJson(response, 400, { ok: false, error: err?.message || String(err) })
      return
    }
    sendJson(response, 200, { ok: true, status: manager.state() })
  })

  register(`${API_PREFIX}/password`, async (request, response) => {
    if (request.method !== 'POST') {
      sendJson(response, 405, { ok: false, error: 'method not allowed' })
      return
    }
    const body = await readJsonBody(request)
    const configSnapshot = store.loadConfig()
    const conn = configSnapshot.connections.find((item) => item.id === body.connectionId)
    if (!conn) {
      sendJson(response, 400, { ok: false, error: `unknown connection: ${body.connectionId}` })
      return
    }
    const jumpIndex = body.jumpIndex
    const ref =
      jumpIndex === undefined || jumpIndex === null
        ? passwordRefOf(conn)
        : passwordRefFor(`${conn.id}_j${Number(jumpIndex) + 1}`)
    const password = body.password
    try {
      if (password === null || password === undefined || password === '') {
        if (credentials) await credentials.unset(ref)
        else store.deleteSecret(ref)
      } else {
        const value = String(password)
        if (!value || value.length > 4096) throw new Error('password must be 1-4096 characters')
        if (credentials) await credentials.set(ref, value)
        else store.writeSecret(ref, value)
      }
    } catch (err) {
      sendJson(response, 400, { ok: false, error: err?.message || String(err) })
      return
    }
    sendJson(response, 200, {
      ok: true,
      configured: password !== null && password !== undefined && password !== '',
    })
  })

  register(`${API_PREFIX}/test`, async (request, response) => {
    if (request.method !== 'POST') {
      sendJson(response, 405, { ok: false, error: 'method not allowed' })
      return
    }
    const body = await readJsonBody(request)
    const draft = body.connection
    if (!draft || typeof draft !== 'object' || !draft.ssh?.host || !draft.ssh?.user) {
      sendJson(response, 400, { ok: false, error: 'connection.ssh.host and connection.ssh.user are required' })
      return
    }
    const result = await manager.testConnection(draft, {
      password: typeof body.password === 'string' && body.password ? body.password : undefined,
    })
    sendJson(response, 200, { ok: true, result })
  })

  register(`${API_PREFIX}/import-ssh-config`, async (request, response) => {
    if (request.method !== 'POST') {
      sendJson(response, 405, { ok: false, error: 'method not allowed' })
      return
    }
    const body = await readJsonBody(request)
    try {
      const hosts = importSshConfig(typeof body.path === 'string' ? body.path : '')
      sendJson(response, 200, { ok: true, hosts })
    } catch (err) {
      sendJson(response, 400, { ok: false, error: err?.message || String(err) })
    }
  })

  // Candidate private key files in ~/.ssh for the settings UI picker.
  // Names and paths only — file contents are never read or exposed here.
  register(`${API_PREFIX}/list-ssh-keys`, async (request, response) => {
    if (request.method !== 'GET') {
      sendJson(response, 405, { ok: false, error: 'method not allowed' })
      return
    }
    const sshDir = path.join(os.homedir(), '.ssh')
    const keys = []
    try {
      for (const name of fs.readdirSync(sshDir)) {
        if (!name.startsWith('id_') || name.endsWith('.pub')) continue
        try {
          const full = path.join(sshDir, name)
          if (fs.statSync(full).isFile()) keys.push({ name, path: full })
        } catch {
          /* skip entries that cannot be stat'd */
        }
      }
    } catch {
      /* ~/.ssh does not exist — empty list */
    }
    keys.sort((a, b) => a.name.localeCompare(b.name))
    sendJson(response, 200, { ok: true, keys, sshDir })
  })

  return manager
}
