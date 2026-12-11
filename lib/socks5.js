/**
 * Minimal SOCKS5 (RFC 1928) TCP CONNECT server, enough for `ssh -D`
 * compatibility. No UDP ASSOCIATE, no auth beyond NO-AUTH, no IPv6
 * compression niceties.
 *
 * createSocks5Server({ onConnect }) returns an unlistened net.Server;
 * the caller binds it (the engine binds 127.0.0.1 only).
 */
import net from 'node:net'
import { pipeBoth, tryDestroy, describeError } from './util.js'

const REPLY = {
  SUCCESS: 0x00,
  GENERAL_FAILURE: 0x01,
  CONNECTION_NOT_ALLOWED: 0x02,
  NETWORK_UNREACHABLE: 0x03,
  HOST_UNREACHABLE: 0x04,
  CONNECTION_REFUSED: 0x05,
  TTL_EXPIRED: 0x06,
  COMMAND_NOT_ALLOWED: 0x07,
  ADDR_TYPE_NOT_SUPPORTED: 0x08,
}

function mapError(err) {
  const code = err && err.code
  if (code === 'ECONNREFUSED') return REPLY.CONNECTION_REFUSED
  if (code === 'ENETUNREACH') return REPLY.NETWORK_UNREACHABLE
  if (code === 'EHOSTUNREACH') return REPLY.HOST_UNREACHABLE
  return REPLY.GENERAL_FAILURE
}

function formatIPv6(buf) {
  const parts = []
  for (let i = 0; i < 8; i += 1) parts.push(buf.readUInt16BE(i * 2).toString(16))
  return parts.join(':')
}

function sendReplyAndClose(socket, code) {
  try {
    socket.write(Buffer.from([0x05, code, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]))
  } catch {
    /* ignore */
  }
  tryDestroy(socket)
}

export function createSocks5Server({ onConnect, log = () => {} }) {
  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0)
    let stage = 'greeting'

    const onData = async (chunk) => {
      buf = Buffer.concat([buf, chunk])
      try {
        if (stage === 'greeting') {
          if (buf.length < 2) return
          const version = buf[0]
          const nmethods = buf[1]
          if (version !== 0x05) return sendReplyAndClose(socket, REPLY.GENERAL_FAILURE)
          if (buf.length < 2 + nmethods) return
          const methods = buf.subarray(2, 2 + nmethods)
          buf = Buffer.alloc(0)
          if (!methods.includes(0x00)) {
            // Only NO-AUTH is supported.
            try {
              socket.write(Buffer.from([0x05, 0xff]))
            } catch {
              /* ignore */
            }
            return tryDestroy(socket)
          }
          socket.write(Buffer.from([0x05, 0x00]))
          stage = 'request'
          return
        }

        if (stage === 'request') {
          if (buf.length < 5) return
          const version = buf[0]
          const command = buf[1]
          const atyp = buf[3]
          if (version !== 0x05) return sendReplyAndClose(socket, REPLY.GENERAL_FAILURE)
          if (command !== 0x01) return sendReplyAndClose(socket, REPLY.COMMAND_NOT_ALLOWED)
          let addrLength = 0
          let host = ''
          if (atyp === 0x01) {
            if (buf.length < 10) return
            host = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`
            addrLength = 10
          } else if (atyp === 0x03) {
            const domainLength = buf[4]
            if (domainLength < 1 || buf.length < 7 + domainLength) return
            host = buf.subarray(5, 5 + domainLength).toString('utf8')
            addrLength = 7 + domainLength
          } else if (atyp === 0x04) {
            if (buf.length < 22) return
            host = formatIPv6(buf.subarray(4, 20))
            addrLength = 22
          } else {
            return sendReplyAndClose(socket, REPLY.ADDR_TYPE_NOT_SUPPORTED)
          }
          const port = buf.readUInt16BE(addrLength - 2)
          buf = Buffer.alloc(0)
          stage = 'connecting'
          let stream
          try {
            stream = await onConnect(host, port)
          } catch (err) {
            log(`socks connect ${host}:${port} failed: ${describeError(err)}`)
            return sendReplyAndClose(socket, mapError(err))
          }
          socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]))
          stage = 'piping'
          socket.removeListener('data', onData)
          pipeBoth(socket, stream)
          return
        }
        // stage 'connecting'/'piping': leftover chunks are ignored; once
        // piping starts the data listener is removed and pipe() takes over.
      } catch {
        tryDestroy(socket)
      }
    }

    socket.on('error', () => tryDestroy(socket))
    socket.on('data', onData)
  })
  return server
}