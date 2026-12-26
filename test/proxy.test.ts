import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { Socket } from 'node:net'
import { test, type TestContext } from 'node:test'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { parseProxy, proxyHost, radarFeed, readBody, resetFeed, viaProxy, type Route } from '../server/proxy.ts'

const config = `<dictionary> {
  HTTPSEnable : 1
  HTTPSPort : 8888
  HTTPSProxy : 127.0.0.1
  ProxyAutoConfigEnable : 0
  ProxyAutoDiscoveryEnable : 0
}`

test('uses only an enabled, explicit system HTTPS proxy', () => {
  assert.deepEqual(parseProxy(config), { host: '127.0.0.1', port: 8888 })
  const ipv6 = parseProxy(config.replace('127.0.0.1', '::1'))
  assert.ok(ipv6)
  assert.equal(proxyHost(ipv6), '[::1]:8888')
  for (const setting of [
    '', config.replace('HTTPSEnable : 1', 'HTTPSEnable : 0'),
    config.replaceAll('HTTPS', 'HTTP'), config.replaceAll('HTTPS', 'SOCKS'),
    config.replace('AutoConfigEnable : 0', 'AutoConfigEnable : 1'),
    config.replace('AutoDiscoveryEnable : 0', 'AutoDiscoveryEnable : 1'),
    config.replace('8888', '0'), config.replace('8888', '65536'),
    config.replace('127.0.0.1', 'user:pass@localhost'),
  ]) assert.equal(parseProxy(setting), null)
})

function loopbackOnly(t: TestContext) {
  const connect = Socket.prototype.connect
  const attempts: number[] = []
  t.mock.method(Socket.prototype, 'connect', function (this: Socket, ...args: unknown[]) {
    const options = (Array.isArray(args[0]) ? args[0][0] : args[0]) as { host?: string; port: number }
    attempts.push(Number(options.port))
    if (options.host !== '127.0.0.1') throw new Error('Non-loopback connection blocked by test')
    return Reflect.apply(connect, this, args)
  })
  return attempts
}

const route: Route = {
  host: 'chatgpt.com',
  path: '/backend-api/codex/responses',
  headers: { Authorization: 'Bearer synthetic-login', 'ChatGPT-Account-Id': 'synthetic-workspace' },
  body: Buffer.from('{"input":"synthetic-prompt"}'),
}

test('no route or unavailable proxy settings stop requests before opening any socket', async t => {
  const attempts = loopbackOnly(t)
  await assert.rejects(viaProxy(route, async () => null))
  await assert.rejects(viaProxy(route, async () => { throw new Error('unavailable') }))
  assert.deepEqual(attempts, [])
})

test('malformed local login metadata fails before the CONNECT handshake', async t => {
  const attempts = loopbackOnly(t)
  const resolve = async () => ({ host: '127.0.0.1', port: 1 })
  await assert.rejects(viaProxy({ ...route, headers: { Authorization: 'Bearer invalid\r\n' } }, resolve))
  await assert.rejects(viaProxy({ ...route, path: '/invalid path' }, resolve))
  await assert.rejects(viaProxy({ ...route, host:'codex-reset.com' } as unknown as Route, resolve))
  assert.deepEqual(attempts, [])
})

test('CONNECT contains no credentials; only the verified TLS origin receives the POST', { timeout: 10_000 }, async t => {
  const attempts = loopbackOnly(t)
  const pem = execFileSync('openssl', [
    'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-keyout', '-', '-out', '-', '-days', '1', '-subj', '/CN=chatgpt.com', '-addext',
    'subjectAltName=DNS:chatgpt.com,DNS:codex-resets.com,DNS:codex-reset.com,DNS:codexradar.com,DNS:speed-api.codexradar.com',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  const cert = pem.slice(pem.indexOf('-----BEGIN CERTIFICATE-----'))
  const trusted = getCACertificates()
  t.after(() => setDefaultCACertificates(trusted))

  const received: unknown[] = []
  const origin = createSecureServer({ key: pem, cert }, async (req, res) => {
    const body = await readBody(req, 1024)
    received.push([req.method, req.url, req.headers.host, req.headers.authorization,
      req.headers['chatgpt-account-id'], body.toString()])
    res.end(req.headers.host==='chatgpt.com'?'via tunnel':'{"data":[]}')
  })
  const proxy = createServer()
  const requests: string[] = []
  let mode = 'allow'
  proxy.on('connect', (req, socket, head) => {
    requests.push([req.method, req.url, ...req.rawHeaders, head.toString()].join(' '))
    if (mode === 'reject') return socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n')
    if (mode === 'extra') return socket.end('HTTP/1.1 200 OK\r\n\r\ninvalid')
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    origin.emit('connection', socket)
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  t.after(() => { proxy.close(); origin.closeAllConnections() })
  const address = proxy.address()
  assert.ok(address && typeof address !== 'string')
  let active = true
  const resolve = async () => active ? { host: '127.0.0.1', port: address.port } : null
  await assert.rejects(viaProxy(route, resolve), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })
  setDefaultCACertificates([cert])
  const response = await viaProxy(route, resolve)
  assert.equal((await readBody(response, 1024)).toString(), 'via tunnel')
  const quota = await viaProxy({ ...route, body: undefined, path: '/backend-api/wham/usage' }, resolve)
  assert.equal((await readBody(quota, 1024)).toString(), 'via tunnel')
  assert.match(requests[0], /^CONNECT chatgpt\.com:443 /)
  const config = {host:'127.0.0.1',port:address.port}
  for (const key of ['resets','forecast'] as const) {
    assert.deepEqual(await resetFeed(key,config,AbortSignal.timeout(2_000)),{data:[]})
  }
  assert.deepEqual(await radarFeed('speed',config,AbortSignal.timeout(2_000)),{data:[]})
  assert.equal(await radarFeed('benchmarks',config,AbortSignal.timeout(2_000)),'{"data":[]}')
  await assert.rejects(viaProxy({ ...route, host: 'api.openai.com' }, resolve), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' })
  mode = 'reject'
  await assert.rejects(viaProxy(route, resolve))
  mode = 'extra'
  await assert.rejects(viaProxy(route, resolve))
  active = false
  await assert.rejects(viaProxy(route, resolve))

  assert.deepEqual(attempts, Array(10).fill(address.port))
  assert.equal(requests.length, 10)
  assert.doesNotMatch(requests.join('\n'), /authorization|account-id|synthetic|backend-api/i)
  assert.deepEqual(received, [
    ['POST', route.path, route.host, route.headers.Authorization, route.headers['ChatGPT-Account-Id'], route.body!.toString()],
    ['GET', '/backend-api/wham/usage', route.host, route.headers.Authorization, route.headers['ChatGPT-Account-Id'], ''],
    ['GET','/api/v1/resets?limit=100','codex-resets.com',undefined,undefined,''],
    ['GET','/api/forecast','codex-reset.com',undefined,undefined,''],
    ['GET','/api/agent-speed/public/models?window=5m&source=all','speed-api.codexradar.com',undefined,undefined,''],
    ['GET','/','codexradar.com',undefined,undefined,''],
  ])
})
