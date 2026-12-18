/**
 * Client-half smoke test: loads client.js with a stubbed module loader and a
 * mock React (hook stubs), runs apply() against a mock ctx, and renders the
 * registered settings section component in both empty and populated states.
 * Catches reference errors in the render path without a browser.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

// --- mock React with hook stubs -------------------------------------------

function makeMockReact(stateSeeds = []) {
  let stateIndex = 0
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState(initial) {
      const index = stateIndex++
      const seeded = index < stateSeeds.length ? stateSeeds[index] : initial
      return [typeof seeded === 'function' ? seeded() : seeded, () => {}]
    },
    useEffect() {},
    useCallback(fn) {
      return fn
    },
    useSyncExternalStore() {},
  }
  return React
}

// --- load client.js through the stubbed module loader ----------------------

function loadClientModule(mockReact) {
  const source = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8')
  let descriptor = null
  const windowStub = {
    __ModuleLoader__: {
      load(desc) {
        descriptor = desc
      },
    },
  }
  // eslint-disable-next-line no-new-func
  new Function('window', source)(windowStub)
  assert.ok(descriptor, 'client.js must call window.__ModuleLoader__.load')
  assert.equal(descriptor.id, 'dsh-ssh-tunnel-manager')
  const requireShim = (name) => {
    if (name === 'react') return mockReact
    throw new Error(`unexpected require: ${name}`)
  }
  return descriptor.factory(requireShim)
}

function makeMockCtx() {
  const registrations = []
  const disposers = []
  const ctx = {
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return typeof dispose === 'function' ? dispose : () => {}
    },
    locale: {
      register(ns, dictionaries) {
        ctx.__dictionaries = dictionaries
        ctx.__ns = ns
      },
      bind() {
        return (key) => key
      },
      subscribe() {
        return () => {}
      },
      getSnapshot() {
        return {}
      },
    },
    slots: {
      inject(name, fn) {
        fn()
        return () => {}
      },
      register(desc, component) {
        registrations.push({ desc, component })
        return () => {}
      },
    },
  }
  ctx.registrations = registrations
  // Runs every effect disposer (e.g. the SSE reconnect loop) so tests do not
  // leave long-lived handles keeping the event loop alive.
  ctx.dispose = () => {
    for (const dispose of disposers.splice(0).reverse()) {
      try {
        dispose()
      } catch {
        /* ignore */
      }
    }
  }
  return ctx
}

// --- tests -----------------------------------------------------------------

test('client module registers the settings section with locale props', (t) => {
  const module = loadClientModule(makeMockReact())
  const ctx = makeMockCtx()
  t.after(() => ctx.dispose())
  module.apply(ctx)

  assert.equal(ctx.__ns, 'dsh-ssh-tunnel-manager')
  assert.ok(ctx.__dictionaries.zh && ctx.__dictionaries.en, 'zh+en dictionaries registered')
  assert.equal(ctx.registrations.length, 2, 'settings section + notice overlay registered')

  const { desc, component } = ctx.registrations[0]
  assert.equal(desc.name, 'settings.section')
  assert.equal(desc.id, 'ssh-tunnel-manager')
  assert.equal(typeof desc.label, 'function')
  assert.equal(desc.label(), 'sectionLabel', 'label thunk resolves through t()')

  const props = desc.inject()
  assert.equal(typeof props.t, 'function', 'inject provides t')
  assert.ok(props.locale && typeof props.locale.subscribe === 'function', 'inject provides locale API')
  assert.equal(typeof component, 'function')

  const notice = ctx.registrations[1]
  assert.equal(notice.desc.name, 'shell.overlay')
  assert.equal(notice.desc.id, 'ssh-tunnel-manager.notice')
  assert.equal(typeof notice.component, 'function')
})

test('section renders empty state without throwing', (t) => {
  const module = loadClientModule(makeMockReact())
  const ctx = makeMockCtx()
  t.after(() => ctx.dispose())
  module.apply(ctx)
  const { component } = ctx.registrations[0]

  const tree = component({ t: (key) => key, locale: ctx.__localeApi || null, close: () => {} })
  assert.equal(tree.type, 'div')
  assert.equal(tree.props.className, 'tm-root')
})

test('section renders populated state (cards, forwards, events)', (t) => {
  const snapshot = {
    ok: true,
    config: {
      version: 1,
      connections: [
        {
          id: 'c1',
          name: 'demo',
          enabled: true,
          ssh: {
            host: 'example.com',
            port: 22,
            user: 'alice',
            auth: { type: 'key', keyPath: '/home/alice/.ssh/id_ed25519' },
            jumps: [{ host: 'jump.example.com', port: 22, user: 'bob', auth: { type: 'password', passwordRef: 'X' } }],
          },
        },
      ],
      forwards: [
        { id: 'f1', connectionId: 'c1', type: 'local', localPort: 8080, remoteHost: '127.0.0.1', remotePort: 80, enabled: true },
        { id: 'f2', connectionId: 'c1', type: 'socks', localPort: 1080, enabled: true },
      ],
    },
    status: {
      connections: [
        {
          id: 'c1',
          phase: 'connected',
          target: 'alice@example.com:22',
          jumpCount: 1,
          lastError: '',
          attempts: 1,
          connectedAt: Date.now(),
          forwards: [
            { id: 'f1', active: true, boundPort: 8080, error: '' },
            { id: 'f2', active: false, boundPort: 0, error: 'x' },
          ],
        },
      ],
      events: [{ t: Date.now(), level: 'info', message: 'connected' }],
    },
    passwords: { c1: { main: false, jumps: [true] } },
    dataDir: '/home/alice/.dsh/data/tunnel-manager',
  }
  // useState order in TunnelSection: snapshot, loadError, draft, importOpen,
  // importHosts, importError, busy, actionError, testResult, confirmDeleteId.
  const seeds = [snapshot, '', null, false, null, '', '', '', null, '']
  const module = loadClientModule(makeMockReact(seeds))
  const ctx = makeMockCtx()
  t.after(() => ctx.dispose())
  module.apply(ctx)
  const { component } = ctx.registrations[0]

  const tree = component({ t: (key) => key, locale: null, close: () => {} })
  assert.equal(tree.type, 'div')
  // Flatten the tree and assert key content is present somewhere.
  const seen = []
  const walk = (node) => {
    if (node == null) return
    if (typeof node === 'string' || typeof node === 'number') {
      seen.push(String(node))
      return
    }
    if (Array.isArray(node)) return node.forEach(walk)
    if (typeof node === 'object') {
      if (node.type !== undefined) {
        if (typeof node.type === 'function') {
          // Invoke function components (all pure in this client) so their
          // output is part of the assertions; a crash fails the test.
          seen.push(node.type.name || 'Component')
          walk(node.type(node.props || {}))
        } else {
          seen.push(String(node.type))
        }
      }
      if (node.props) walk(node.props.children)
      if (node.children) walk(node.children)
    }
  }
  walk(tree)
  const joined = JSON.stringify(seen)
  assert.ok(joined.includes('demo'), 'connection name rendered')
  assert.ok(joined.includes('phaseConnected'), 'phase label rendered')
  assert.ok(joined.includes('recentEvents'), 'events section rendered')
  assert.ok(joined.includes('configDir'), 'data dir footer rendered')
})