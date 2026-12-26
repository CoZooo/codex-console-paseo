import assert from 'node:assert/strict'
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http'
import { test, type TestContext } from 'node:test'
import { Gateway } from '../server/gateway.ts'
import { Directory, rank } from '../server/routing.ts'
import { Preferences } from '../server/preferences.ts'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Route } from '../server/proxy.ts'
import type { Credential } from '../shared/types.ts'

type Lease = Awaited<ReturnType<Gateway['bind']>>
type Reply = { status: number; body: string; headers: IncomingMessage['headers'] }

function grant(name: string, used: number, options: Partial<Credential> = {}): Credential {
  return {
    kind: 'chatgpt', source: 'codex', ref: name, userId: name, workspaceId: 'team-' + name,
    accessToken: 'synthetic-' + name, windows: [{ minutes: 300, resetAt: null, used }], ...options,
  }
}

const body = JSON.stringify({ model: 'fixture', input: 'test', stream: true })

function post(lease: Lease, options: {
  path?: string
  model?:string
  headers?: Record<string, string>
  onData?: () => void
} = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: '127.0.0.1', port: lease.port, method: 'POST', agent: false,
      path: options.path ?? '/v1/responses',
      headers: { Authorization: 'Bearer ' + lease.secret, 'Content-Type': 'application/json', ...options.headers },
    }, res => {
      let data = ''
      res.on('data', chunk => {
        data += chunk.toString()
        options.onData?.()
      })
      res.on('error', reject)
      res.on('end', () => resolve({ status: res.statusCode!, body: data, headers: res.headers }))
    })
    req.on('error', reject)
    req.setTimeout(3000, () => req.destroy(new Error('loopback timeout')))
    req.end(options.model ? JSON.stringify({...JSON.parse(body),model:options.model}) : body)
  })
}

async function fixture(t: TestContext, credentials: Credential[], reply: (res: ServerResponse, attempt: number) => void) {
  const routes: Route[] = []
  const server = createServer((req, res) => {
    req.resume()
    reply(res, routes.length)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const directory = new Directory(async () => ({ credentials, issues: [] }))
  const gw = new Gateway(directory, async route => {
    routes.push(route)
    return new Promise<IncomingMessage>((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1', port: address.port, method: 'POST', agent: false,
        path: route.path, headers: route.headers, signal: route.signal,
      }, resolve)
      req.on('error', reject)
      req.end(route.body)
    })
  })
  t.after(() => gw.close())
  const { accounts } = await directory.snapshot()
  gw.rotation = true
  return { gw, routes, accounts, directory }
}

test('automatic 429 failover preserves the request and cools down the whole identity', async t => {
  const { gw, routes, directory, accounts } = await fixture(t, [
    grant('a', 10), grant('a', 10, { source: 'magpie', accessToken: 'a-second' }), grant('b', 70),
  ], (res, attempt) => {
    if (attempt === 1) res.writeHead(429, { 'retry-after': '45' }).end('sensitive upstream error')
    else res.writeHead(200, { 'content-type': 'text/event-stream' }).end('data: done\n\n')
  })
  const agent = await gw.bind('auto')
  const result = await post(agent)
  assert.equal(result.status, 200)
  assert.equal(result.body, 'data: done\n\n')
  assert.equal(gw.forAgent('auto')?.active, accounts[1].id)
  assert.equal((await directory.snapshot()).accounts[0].status, 'limited')
  await post(await gw.bind('another'))
  assert.deepEqual(routes.map(r => r.headers['ChatGPT-Account-Id']), ['team-a', 'team-b', 'team-b'])
  assert.ok(routes.every(route => route.body?.toString() === body))
})

test('pinned agent does not cross accounts on 429 or if its account is unavailable', async t => {
  const { gw, routes, accounts } = await fixture(t, [grant('a', 10), grant('b', 70)], res => {
    res.writeHead(429).end('synthetic-a')
  })
  const pinned = await gw.bind('pinned', accounts[0].id)
  assert.equal((await post(pinned)).status, 409)
  assert.equal((await post(pinned)).status, 409)
  assert.equal(routes.length, 1)
  assert.equal(routes[0].headers.Authorization, 'Bearer synthetic-a')
})

test('401 switches grants of one identity and does not reuse a rejected token', async t => {
  const { gw, routes, accounts } = await fixture(t, [
    grant('a', 10), grant('a', 10, { source: 'codex-plus' }),
    grant('a', 10, { source: 'magpie', accessToken: 'other-grant' }), grant('b', 0),
  ], (res, attempt) => {
    if (attempt === 1) res.writeHead(401).end('synthetic-a')
    else res.writeHead(200, { 'set-cookie': 'private', 'x-request-id': 'trace', 'x-secret': 'other-grant' }).end('{}')
  })
  const pinned = await gw.bind('pinned', accounts[0].id)
  const result = await post(pinned, {
    path: '/v1/responses/compact',
    headers: { 'ChatGPT-Account-Id': 'spoof', Cookie: 'private', 'x-secret': 'client-only' },
  })
  assert.equal(result.status, 200)
  assert.equal(result.headers['x-request-id'], 'trace')
  assert.equal(result.headers['set-cookie'], undefined)
  assert.ok(!/synthetic-a|other-grant|client-only/.test(JSON.stringify({ result, accounts })))
  assert.ok(routes.every(r => r.host === 'chatgpt.com' && r.path === '/backend-api/codex/responses/compact'))
  assert.ok(routes.every(r => r.headers['ChatGPT-Account-Id'] === 'team-a'))
  assert.ok(!JSON.stringify(routes).includes(pinned.secret))
  assert.ok(!JSON.stringify(routes).includes('client-only'))
  await post(pinned)
  assert.deepEqual(routes.map(r => r.headers.Authorization), ['Bearer synthetic-a', 'Bearer other-grant', 'Bearer other-grant'])
})

test('wrong, expired and cross-origin leases cannot reach upstream', async t => {
  const { gw, routes } = await fixture(t, [grant('a', 0)], res => res.end())
  const previous = await gw.bind('agent')
  const active = await gw.bind('agent')
  assert.equal((await post(previous)).status, 403)
  assert.equal((await post({ ...active, secret: 'invalid' })).status, 403)
  assert.equal((await post(active, { headers: { Origin: 'https://example.invalid' } })).status, 403)
  assert.equal((await post(active, { path: '/v1/models' })).status, 404)
  gw.release('agent')
  assert.equal((await post(active)).status, 403)
  assert.equal(routes.length, 0)
})

test('a non-retriable failure does not expose upstream data or try another account', async t => {
  const { gw, routes } = await fixture(t, [grant('a', 10), grant('b', 60)], res => {
    res.writeHead(500, { 'x-secret': 'synthetic-a' }).end('synthetic-a')
  })
  const result = await post(await gw.bind('auto'))
  assert.equal(result.status, 500)
  assert.ok(!JSON.stringify(result).includes('synthetic-a'))
  assert.equal(routes.length, 1)
})

test('an interrupted stream after the first bytes never replays the turn', async t => {
  let stream: ServerResponse | undefined
  const { gw, routes } = await fixture(t, [grant('a', 10), grant('b', 60)], res => {
    stream = res
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: first\n\n')
  })
  let received = false
  const lease = await gw.bind('auto')
  await assert.rejects(post(lease, { onData() {
    received = true
    stream?.destroy()
  } }), { code: 'ECONNRESET' })
  assert.equal(received, true)
  assert.equal(routes.length, 1)
})

test('turning rotation off while an upstream is returning 429 prevents any new login being tried', async t => {
  const { gw, routes } = await fixture(t, [grant('a', 10), grant('b', 60)], res => {
    gw.rotation = false
    res.writeHead(429).end()
  })
  const lease = await gw.bind('scoped')
  assert.equal((await post(lease)).status, 409)
  assert.equal((await post(lease)).status, 409)
  assert.equal(routes.length, 1)
  gw.stop()
  assert.equal((await post(lease)).status, 403)
})

test('manual routing keeps the in-flight turn on its original identity and never promotes an API key', async t => {
  const { gw, accounts, routes } = await fixture(t, [
    grant('a', 0), grant('b', 5),
    grant('key', 0, {kind:'api-key',baseUrl:'https://api.openai.com/v1'}),
  ], (res, attempt) => res.writeHead(attempt === 2 ? 429 : 200).end())
  gw.rotation = false
  const lease = await gw.bind('scoped', accounts[0].id)
  const binding = gw.forAgent('scoped')!
  binding.turn = binding.choice
  binding.choice = accounts[1].id
  assert.equal((await post(lease)).status, 200)
  assert.equal((await post(lease)).status, 409)
  binding.turn = undefined
  assert.equal((await post(lease)).status, 200)
  assert.deepEqual(routes.map(r => r.headers['ChatGPT-Account-Id']), ['team-a','team-a','team-b'])
})

test('preemptive rotation needs a known quota at least five percentage points better',async t=>{
  const {accounts}=await fixture(t,[grant('a',93),grant('b',89),grant('c',0,{windows:[]}),grant('d',88)],res=>res.end())
  const [a,b,c,d]=accounts
  for (const strategy of ['balance','reset','priority'] as const) {
    assert.equal(rank([a,b,c],a.id,strategy,10)[0],a)
    assert.equal(rank([a,b,c,d],a.id,strategy,10)[0],d)
    assert.equal(rank([a,d],a.id,strategy,0)[0],a)
    assert.equal(rank([a,d],a.id,strategy,5)[0],a)
    assert.equal(rank([a,d],d.id,strategy,15)[0],d)
  }
})

test('explicit model rejection is scoped to the selected model, never to the whole account',async t=>{
  const {gw,routes,accounts}=await fixture(t,[grant('a',1),grant('b',80)],(res,attempt)=>{
    if (attempt===1) res.writeHead(400).end(JSON.stringify({error:{code:'unsupported_model'}}))
    else res.end('done')
  })
  assert.equal((await post(await gw.bind('first'))).status,200)
  assert.equal((await post(await gw.bind('second'))).status,200)
  assert.equal((await post(await gw.bind('third'),{model:'other'})).status,200)
  assert.deepEqual(routes.map(r=>r.headers['ChatGPT-Account-Id']),['team-a','team-b','team-b','team-a'])
  assert.equal(gw.forAgent('second')?.active,accounts[1].id)
})

test('retry temporary failure on the same account, then try one alternative at most',async t=>{
  const {gw,directory,accounts,routes}=await fixture(t,[grant('a',1),grant('b',5),grant('c',15)],res=>res.writeHead(503).end())
  const prefs=new Preferences(await mkdtemp(join(tmpdir(),'console-gateway-')))
  directory.configure(await prefs.read())
  const events:string[]=[]
  const lease=await gw.bind('transient')
  gw.forAgent('transient')!.onRoute=event=>events.push(event.reason)
  assert.equal((await post(lease)).status,503)
  assert.deepEqual(events,['retry'])
  assert.equal(gw.forAgent('transient')?.active,undefined)
  assert.deepEqual(routes.map(r=>r.headers['ChatGPT-Account-Id']),['team-a','team-a','team-b'])
  assert.equal((await post(await gw.bind('fixed',accounts[0].id))).status,503)
  assert.deepEqual(routes.slice(3).map(r=>r.headers['ChatGPT-Account-Id']),['team-a','team-a'])
})
