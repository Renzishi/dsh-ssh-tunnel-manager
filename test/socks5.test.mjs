import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { createSocks5Server } from '../lib/socks5.js'

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
}

function collect(socket) {
  const state = { buf: Buffer.alloc(0), closed: false }
  socket.on('data', (chunk) => {
    state.buf = Buffer.concat([state.buf, chunk])
  })
  socket.on('close', () => {
    state.closed = true
  })
  socket.on('error', () => {
    state.closed = true
  })
  return state
}

async function expectBytes(socket, state, count, timeoutMs = 5000) {
  const start = Date.now()
  while (state.buf.length < count) {
    if (state.closed) throw new Error('socket closed before expected bytes')
    if (Date.now() - start > timeoutMs) throw new Error('timeout waiting for bytes')
    await delay(20)
  }
  const out = state.buf.subarray(0, count)
  state.buf = state.buf.subarray(count)
  return out
}

async function connectSocket(port) {
  const socket = net.connect(port, '127.0.0.1')
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve)
    socket.once('error', reject)
  })
  return socket
}

function startEchoServer() {
  const server = net.createServer((socket) => {
    socket.on('error', () => {})
    socket.on('data', (data) => socket.write(data))
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
}

test('SOCKS5 CONNECT with IPv4 address pipes data', async () => {
  const echo = await startEchoServer()
  const echoPort = echo.address().port
  const server = createSocks5Server({
    onConnect: (host, port) =>
      new Promise((resolve, reject) => {
        const socket = net.connect(port, host, () => resolve(socket))
        socket.once('error', reject)
      }),
  })
  await listen(server)
  const socksPort = server.address().port

  const socket = await connectSocket(socksPort)
  const state = collect(socket)
  socket.write(Buffer.from([0x05, 0x01, 0x00]))
  const greeting = await expectBytes(socket, state, 2)
  assert.deepEqual([...greeting], [0x05, 0x00])

  const ip = [127, 0, 0, 1]
  const request = Buffer.alloc(10)
  request.writeUInt8(0x05, 0)
  request.writeUInt8(0x01, 1)
  request.writeUInt8(0x00, 2)
  request.writeUInt8(0x01, 3)
  ip.forEach((octet, index) => request.writeUInt8(octet, 4 + index))
  request.writeUInt16BE(echoPort, 8)
  socket.write(request)

  const reply = await expectBytes(socket, state, 10)
  assert.equal(reply[1], 0x00, 'reply should be SUCCESS')

  socket.write('ping')
  const echoed = await expectBytes(socket, state, 4)
  assert.equal(echoed.toString(), 'ping')

  socket.destroy()
  server.close()
  echo.close()
})

test('SOCKS5 CONNECT with domain address works', async () => {
  const echo = await startEchoServer()
  const echoPort = echo.address().port
  const server = createSocks5Server({
    onConnect: (host, port) =>
      new Promise((resolve, reject) => {
        const socket = net.connect(port, host === 'localhost' ? '127.0.0.1' : host, () => resolve(socket))
        socket.once('error', reject)
      }),
  })
  await listen(server)
  const socksPort = server.address().port

  const socket = await connectSocket(socksPort)
  const state = collect(socket)
  socket.write(Buffer.from([0x05, 0x01, 0x00]))
  await expectBytes(socket, state, 2)

  const domain = Buffer.from('localhost', 'utf8')
  const request = Buffer.alloc(7 + domain.length)
  request.writeUInt8(0x05, 0)
  request.writeUInt8(0x01, 1)
  request.writeUInt8(0x00, 2)
  request.writeUInt8(0x03, 3)
  request.writeUInt8(domain.length, 4)
  domain.copy(request, 5)
  request.writeUInt16BE(echoPort, 5 + domain.length)
  socket.write(request)

  const reply = await expectBytes(socket, state, 10)
  assert.equal(reply[1], 0x00)

  socket.destroy()
  server.close()
  echo.close()
})

test('SOCKS5 rejects unsupported command with 0x07', async () => {
  const server = createSocks5Server({ onConnect: () => Promise.reject(new Error('unused')) })
  await listen(server)
  const socksPort = server.address().port

  const socket = await connectSocket(socksPort)
  const state = collect(socket)
  socket.write(Buffer.from([0x05, 0x01, 0x00]))
  await expectBytes(socket, state, 2)
  // BIND command (0x02) is not supported.
  const request = Buffer.alloc(10)
  request.writeUInt8(0x05, 0)
  request.writeUInt8(0x02, 1)
  request.writeUInt8(0x00, 2)
  request.writeUInt8(0x01, 3)
  request.writeUInt16BE(80, 8)
  socket.write(request)
  const reply = await expectBytes(socket, state, 10)
  assert.equal(reply[1], 0x07)
  socket.destroy()
  server.close()
})

test('SOCKS5 rejects clients offering no acceptable auth method', async () => {
  const server = createSocks5Server({ onConnect: () => Promise.reject(new Error('unused')) })
  await listen(server)
  const socksPort = server.address().port

  const socket = await connectSocket(socksPort)
  const state = collect(socket)
  socket.write(Buffer.from([0x05, 0x01, 0x02])) // only GSSAPI
  const greeting = await expectBytes(socket, state, 2)
  assert.deepEqual([...greeting], [0x05, 0xff])
  socket.destroy()
  server.close()
})

test('SOCKS5 maps connection refused to 0x05', async () => {
  // Bind then close a port so connections to it are refused.
  const dummy = net.createServer(() => {})
  await listen(dummy)
  const deadPort = dummy.address().port
  await new Promise((resolve) => dummy.close(resolve))

  const server = createSocks5Server({
    onConnect: (host, port) =>
      new Promise((resolve, reject) => {
        const socket = net.connect(port, host, () => resolve(socket))
        socket.once('error', reject)
      }),
  })
  await listen(server)
  const socksPort = server.address().port

  const socket = await connectSocket(socksPort)
  const state = collect(socket)
  socket.write(Buffer.from([0x05, 0x01, 0x00]))
  await expectBytes(socket, state, 2)
  const request = Buffer.alloc(10)
  request.writeUInt8(0x05, 0)
  request.writeUInt8(0x01, 1)
  request.writeUInt8(0x00, 2)
  request.writeUInt8(0x01, 3)
  request.writeUInt8(127, 4)
  request.writeUInt8(0, 5)
  request.writeUInt8(0, 6)
  request.writeUInt8(1, 7)
  request.writeUInt16BE(deadPort, 8)
  socket.write(request)
  const reply = await expectBytes(socket, state, 10)
  assert.equal(reply[1], 0x05)
  socket.destroy()
  server.close()
})