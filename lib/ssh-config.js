/**
 * Import helper: parse an OpenSSH client config (~/.ssh/config) into a flat
 * list of host candidates for the settings UI. Values are copied into the
 * tunnel form; the parser is never a runtime dependency of a tunnel.
 *
 * Not supported in v1 (reported back to the UI): Include directives,
 * ProxyCommand, Match blocks, key-only options such as CertificateFile.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse } from 'ssh-config'
import { expandTilde } from './store.js'

function parseProxyJump(value) {
  const text = String(value || '').trim()
  if (!text) return []
  return text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      let user = ''
      let rest = part
      const at = rest.lastIndexOf('@')
      if (at >= 0) {
        user = rest.slice(0, at)
        rest = rest.slice(at + 1)
      }
      let host = rest
      let port = 22
      if (rest.startsWith('[')) {
        const end = rest.indexOf(']')
        if (end > 0) {
          host = rest.slice(1, end)
          const remainder = rest.slice(end + 1)
          if (remainder.startsWith(':')) {
            const parsed = Number.parseInt(remainder.slice(1), 10)
            if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) port = parsed
          }
        }
      } else {
        const colon = rest.lastIndexOf(':')
        if (colon > 0) {
          host = rest.slice(0, colon)
          const parsed = Number.parseInt(rest.slice(colon + 1), 10)
          if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) port = parsed
        }
      }
      return { host, port, user }
    })
}

/** The ssh-config parser tokenizes values with spaces into {val} arrays. */
function stringifyValue(value) {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) {
    return value
      .map((token) => {
        if (token && typeof token === 'object') return String(token.val ?? '')
        return String(token)
      })
      .join(' ')
      .trim()
  }
  return String(value).trim()
}

/** Parse config text into host candidates (wildcard Host * entries skipped). */
export function parseSshConfigText(text) {
  let blocks
  try {
    blocks = parse(String(text ?? ''))
  } catch {
    return []
  }
  const hosts = []
  for (const block of blocks) {
    if (!block || block.param !== 'Host' || !block.value) continue
    const names = String(block.value).trim().split(/\s+/).filter(Boolean)
    if (names.length === 0 || names.includes('*')) continue
    const props = {}
    for (const line of block.config || []) {
      if (!line || line.type !== 1 || !line.param) continue
      props[String(line.param).toLowerCase()] = stringifyValue(line.value)
    }
    const name = names[0]
    const hostName = props.hostname || name
    let port = 22
    const parsedPort = Number.parseInt(props.port || '', 10)
    if (Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535) port = parsedPort
    hosts.push({
      name,
      hostName,
      port,
      user: props.user || '',
      identityFile: props.identityfile || '',
      proxyCommand: props.proxycommand || '',
      proxyJump: parseProxyJump(props.proxyjump || ''),
    })
  }
  return hosts
}

/**
 * Read and parse an ssh config file. Defaults to ~/.ssh/config.
 * Throws when the file is missing or unreadable.
 */
export function importSshConfig(configPath) {
  const file =
    configPath && String(configPath).trim()
      ? expandTilde(String(configPath).trim())
      : path.join(os.homedir(), '.ssh', 'config')
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (err) {
    throw new Error(`Cannot read SSH config ${file}: ${err.message}`)
  }
  return parseSshConfigText(text)
}