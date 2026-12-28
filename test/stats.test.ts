import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFile, mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as zlib from 'node:zlib'
import { estimateUsage, readAudit, readResponseIndex, readStats } from '../server/stats/index.ts'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'codex-console-stats-'))
  const dir = join(root, 'sessions', '2026', '12', '20')
  await mkdir(dir, { recursive: true })
  return { root, path: (id: string) => join(dir, 'rollout-2026-12-20T11-00-00-' + id + '.jsonl') }
}

const row = (type: string, payload: object, timestamp = Date.now()) =>
  JSON.stringify({ timestamp: new Date(timestamp).toISOString(), type, payload }) + '\n'
const event = (type: string, payload: object = {}) => row('event_msg', { type, ...payload })
const usage = (input: number, output: number) => ({
  input_tokens: input, cached_input_tokens: input / 2, output_tokens: output,
  reasoning_output_tokens: output / 2, total_tokens: input + output,
})
const snapshot = (input: number, output: number) => event('token_count', {
  info: { total_token_usage: usage(input, output), last_token_usage: usage(10, 6), model_context_window: 500 },
})

test('response usage wins over repeated cumulative snapshots and excludes inherited records', async () => {
  const { root, path } = await fixture()
  const record = row('token_usage_record', { response_id: 'r1', model: 'test-a', usage: usage(40, 10) })
  await writeFile(path('a'), [
    row('session_meta', { id: 'a', cwd: '/hidden' }),
    row('token_usage_record', { thread_id: 'another', usage: usage(1000, 1000) }),
    event('task_started'), snapshot(440, 20), record, record, snapshot(440, 20),
    row('token_usage_record', { response_id: 'r2', model: 'test-b', usage: usage(10, 4) }),
    event('task_complete', { duration_ms: 2000, last_agent_message: 'hidden' }),
    event('patch_apply_end', { success: true, changes: { '/hidden/foo.ts': { patch: 'hidden' }, '.env': {} } }),
    event('patch_apply_end', { success: false, changes: { 'failed.ts': {} } }),
  ].join(''))
  const stats = await readStats([root, root])
  assert.equal(stats.input, 50)
  assert.equal(stats.output, 14)
  assert.equal(stats.reasoning, 7)
  assert.equal(stats.cached, 25)
  assert.equal(stats.daily.length, 30)
  assert.equal(stats.daily.reduce((n, d) => n + d.tokens, 0), 64)
  assert.deepEqual(stats.models.map(m => [m.model, m.tokens, m.requests]), [['test-a', 50, 1], ['test-b', 14, 1]])
  const session = stats.sessions[0]
  assert.equal(session.tokensPerSecond, 7)
  assert.equal(session.contextUsed, 16)
  assert.equal(session.contextSize, 500)
  assert.deepEqual(session.files, ['foo.ts'])
  assert.doesNotMatch(JSON.stringify(stats), /hidden|failed|\.env/)
})

test('legacy snapshots count deltas across days and resume at incomplete lines only once', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date().setHours(12, 0, 0, 0) })
  const { root, path } = await fixture()
  const old = Date.now() - 36 * 86_400_000
  const base = JSON.parse(snapshot(200, 80)).payload
  const next = snapshot(250, 92)
  await writeFile(path('legacy'), [
    row('event_msg', base, old), row('turn_context', { model: 'legacy' }),
    'bad json\n', snapshot(220, 90), snapshot(220, 90), next.slice(0, -20),
  ].join(''))
  const before = await readStats([root])
  assert.deepEqual(before.models.map(m => [m.model, m.tokens, m.legacyTokens]), [['legacy', 30, 30]])
  await appendFile(path('legacy'), next.slice(-20) + event('turn_complete'))
  assert.deepEqual(before, await readStats([root], 'legacy'))
  t.mock.timers.tick(11_000)
  const [a, b] = await Promise.all([readStats([root]), readStats([root])])
  assert.deepEqual(a, b)
  assert.equal(a.input, 50)
  assert.equal(a.output, 12)
  assert.deepEqual(a, await readStats([root]))
  await writeFile(path('legacy'), snapshot(10, 4))
  t.mock.timers.tick(11_000)
  assert.equal((await readStats([root])).input, 10)
})

test('requested thread and children stay visible across roots with more than 50 active threads', async () => {
  const main = await fixture()
  const managed = await fixture()
  const yesterday = Date.now() - 86_400_000
  await writeFile(main.path('parent'), row('session_meta', { id: 'parent' }, yesterday))
  await writeFile(managed.path('child'), row('session_meta', {
    id: 'child', source: { subagent: { thread_spawn: { parent_thread_id: 'parent' } } },
  }, yesterday))
  await Promise.all(Array.from({ length: 51 }, (_, i) => writeFile(main.path('other-' + i), snapshot(4, 2))))
  await writeFile(managed.path('other-1'), snapshot(4, 2))
  await symlink(main.path('other-1'), managed.path('copy'))
  const stats = await readStats([main.root, managed.root], 'parent')
  assert.equal(stats.sessions.length, 50)
  assert.deepEqual(stats.sessions.slice(0, 2).map(s => s.threadId), ['parent', 'child'])
  assert.equal(stats.input, 51 * 4)
})

test('reads compressed archived sessions', { skip: !zlib.zstdCompressSync }, async () => {
  const { root } = await fixture()
  const dir = join(root, 'archived_sessions')
  await mkdir(dir)
  await writeFile(join(dir, 'rollout-2026-12-20T11-00-00-demo.jsonl.zst'), zlib.zstdCompressSync(snapshot(20, 8)))
  const stats = await readStats([root])
  assert.equal(stats.output, 8)
})

test('keeps gateway identity separate from model slugs and counts nonadjacent replays once per thread', async () => {
  const { root, path } = await fixture()
  const shared = row('token_usage_record', { response_id: 'resp-1', usage: usage(40, 10) })
  await writeFile(path('plus'), [
    row('session_meta', { id: 'plus', model_provider: 'CodexPlusPlus' }),
    row('turn_context', { model: 'gateway/推理+ (fast)' }),
    shared,
    row('token_usage_record', { response_id: 'resp-2', model: 'group/daily:free', usage: usage(20, 6) }),
    shared, snapshot(60, 16), event('task_complete'),
  ].join(''))
  await writeFile(path('bird'), [
    row('session_meta', { id: 'bird', model_provider: 'magpie' }),
    row('turn_context', { model: 'group/daily:free' }), shared,
    row('token_usage_record', { response_id: '', usage: usage(6, 2) }),
    row('token_usage_record', { response_id: '', usage: usage(8, 2) }),
  ].join(''))
  await writeFile(path('custom'), [
    row('session_meta', { id: 'custom', model_provider: 'my-team_v2' }),
    row('turn_context', { model: 'magpie/gateway' }), snapshot(8, 2),
  ].join(''))
  const stats = await readStats([root])
  assert.deepEqual(Object.fromEntries(stats.sessions.map(s => [s.threadId, s.provider])), {
    plus: 'CodexPlusPlus', bird: 'magpie', custom: 'my-team_v2',
  })
  assert.deepEqual(stats.models.map(m => [m.model, m.tokens, m.requests]), [
    ['group/daily:free', 94, 4],
    ['gateway/推理+ (fast)', 50, 1],
    ['magpie/gateway', 10, 0],
  ])
  assert.equal(stats.input + stats.output, 154)
})

test('groups auto and direct model slugs while preserving provider and request evidence',async()=>{
  const {root,path}=await fixture()
  const model='gpt-6.1-sol'
  for(const [id,provider,name] of [['one','magpie','auto/'+model],['two','openai',model],['three','magpie','native-route/'+model]]) {
    await writeFile(path(id),row('session_meta',{id,model_provider:provider})+
      row('token_usage_record',{response_id:id,thread_id:id,model:name,usage:usage(100,10)}))
  }
  const stats=await readStats([root],undefined,{model})
  assert.deepEqual(stats.availableModels,[model])
  assert.equal(stats.models.length,1)
  assert.equal(stats.models[0].requests,3)
  assert.equal(stats.byProvider?.length,2)
  assert.equal((await readStats([root],undefined,{model:'auto/'+model,provider:'magpie'})).requests,2)
  assert.equal((await readResponseIndex([root])).get('three')?.model,'native-route/'+model)
  assert.equal((await readResponseIndex([root])).get('one')?.model,'auto/'+model)
})

test('unsafe provider and model values are omitted without dropping usage or guessing the gateway', async () => {
  const { root, path } = await fixture()
  const values = [
    'https://private.invalid/path', 'sk-test-private', 'Bearer private', 'gateway/api_key-private',
    'private@example.com', 'eyJprivate.another.segment', 'private' + 'a'.repeat(64),
  ]
  await Promise.all(values.map((value, i) => writeFile(path('bad-' + i), [
    row('session_meta', { model_provider: value }),
    row('turn_context', { model: value }), snapshot(8, 2),
  ].join(''))))
  const stats = await readStats([root])
  assert.ok(stats.sessions.every(session => !session.provider))
  assert.doesNotMatch(JSON.stringify(stats), /private/)
  assert.equal(stats.input + stats.output, 10 * values.length)
})

test('calendar, gateway and model filters intersect at usage time and retain all 30-day options', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date().setHours(12, 0, 0, 0) })
  const { root, path } = await fixture()
  const ago = (days: number) => new Date().setDate(new Date().getDate() - days)
  const sample = (provider: string, model: string, days: number, input: number) =>
    row('session_meta', { model_provider: provider }, ago(days))
    + row('token_usage_record', { model, response_id: model + days, usage: usage(input, 2) }, ago(days))
  await writeFile(path('switched'), [
    sample('outside', 'obsolete', 30, 100),
    sample('magpie', 'group/large', 29, 90),
    sample('CodexPlusPlus', 'gateway/medium', 7, 80),
    sample('magpie', 'group/large', 6, 60),
    sample('CodexPlusPlus', 'group/large', 2, 40),
    sample('magpie', 'group/small', 0, 20),
    snapshot(290, 10),
  ].join(''))
  const all = await readStats([root])
  assert.deepEqual(all.providers, ['CodexPlusPlus', 'magpie'])
  assert.deepEqual(all.availableModels, ['gateway/medium', 'group/large', 'group/small'])
  assert.equal(all.input, 290)
  assert.equal(all.sessions[0].model, 'group/small')
  const week = await readStats([root], undefined, { days: 7, model: 'group/large' })
  assert.equal(week.input, 100)
  assert.equal(week.output, 4)
  assert.deepEqual(week.daily.map(d => d.tokens), [62, 0, 0, 0, 42, 0, 0])
  const selected = await readStats([root], 'switched', { days: 7, provider: 'magpie', model: 'group/large' })
  assert.equal(selected.input, 60)
  assert.equal(selected.sessions[0].model, 'group/large')
  assert.equal(selected.sessions[0].contextUsed, undefined)
  assert.deepEqual(selected.availableModels, all.availableModels)
  assert.deepEqual(selected.providers, all.providers)
  const today = await readStats([root], undefined, { days: 1 })
  assert.equal(today.daily.length, 1)
  assert.equal(today.input, 20)
  const empty = await readStats([root], 'switched', { days: 1, provider: 'CodexPlusPlus' })
  assert.equal(empty.input, 0)
  assert.equal(empty.sessions.length, 0)
  assert.deepEqual(empty.providers, all.providers)
  assert.deepEqual(await readStats([root]), all)
})

test('priced and unpriced usage reconcile without counting cached or reasoning tokens twice', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date().setHours(12, 0, 0, 0) })
  const { root, path } = await fixture()
  const paid = row('token_usage_record', { response_id: 'paid', model: 'A', usage: usage(2_000_000, 1_000_000) })
  await writeFile(path('live'), [
    row('session_meta', { model_provider: 'magpie' }), paid,
    row('token_usage_record', { response_id: 'extra', model: 'B', usage: usage(80, 20) }),
    paid, snapshot(2_000_080, 1_000_020), event('task_complete'),
  ].join(''))
  await writeFile(path('old'), [
    row('session_meta', { model_provider: 'CodexPlusPlus' }),
    row('turn_context', { model: 'A' }),
    snapshot(1_000_000, 500_000), snapshot(1_000_000, 500_000),
  ].join(''))
  const prices = { A: { input: 2, cached: 0.5, output: 8 } }
  const stats = await readStats([root], 'live', {}, prices)
  assert.equal(stats.requests, 2)
  assert.equal(stats.cost, 15.75)
  assert.equal(stats.unpricedTokens, 100)
  assert.equal(stats.legacyTokens, 1_500_000)
  assert.equal(stats.sessions[0].cost, 10.5)
  assert.equal(stats.sessions[0].requests, 2)
  assert.equal(stats.sessions[1].requests, 0)
  assert.equal(stats.models[1].cost, undefined)
  assert.equal(stats.daily.at(-1)?.cost, 15.75)
  assert.deepEqual(stats.byProvider?.map(g => [g.provider, g.cost]), [['magpie', 10.5], ['CodexPlusPlus', 5.25]])
  const legacy = await readAudit([root], { threadId: 'old' }, prices)
  assert.equal(legacy.total, 1)
  assert.equal(legacy.items[0].estimated, true)
  assert.equal(legacy.items[0].cost, 5.25)
  const free = await readStats([root], undefined, { model: 'B' }, { B: { input: 0, cached: 0, output: 0 } })
  assert.equal(free.cost, 0)
  assert.equal(free.unpricedTokens, undefined)
  assert.equal((await readStats([root])).cost, undefined)
})

test('audit pages reconcile across filters and never export identifiers, messages or tool payloads', async () => {
  const { root, path } = await fixture()
  const rows = Array.from({ length: 25 }, (_, i) => row('token_usage_record', {
    response_id: 'private-' + i, model: i === 0 ? 'other' : 'test', usage: usage(2 * i, 2),
  }, Date.now() - 25 + i))
  await writeFile(path('test'), [
    row('session_meta', { model_provider: 'magpie' }),
    row('response_item', { type: 'message', text: 'private' }),
    ...rows, rows[5], event('task_complete', { last_agent_message: 'private' }),
  ].join(''))
  const options = { threadId: 'test', model: 'test', provider: 'magpie' }
  const first = await readAudit([root], options)
  const last = await readAudit([root], { ...options, offset: 20 })
  assert.equal(first.total, 24)
  assert.equal(first.items.length, 20)
  assert.equal(last.items.length, 4)
  const items = [...first.items, ...last.items]
  assert.deepEqual(items.map(i => i.input), Array.from({ length: 24 }, (_, i) => 48 - 2 * i))
  assert.doesNotMatch(JSON.stringify(items), /private/)
  assert.equal((await readAudit([root], { ...options, provider: 'other' })).total, 0)
})

test('rolling hours cross midnight, annual data stays opt-in and cache use follows the responding model', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date().setHours(12, 0, 0, 0) })
  const { root, path } = await fixture()
  const hour = 3_600_000
  const point = (model: string, ago: number, input: number) => row('token_usage_record', {
    response_id: 'request-' + ago, model, usage: usage(input, 4),
  }, Date.now() - ago)
  await writeFile(path('windows'), [
    point('old', 370 * 24 * hour, 64), point('annual', 180 * 24 * hour, 32),
    point('edge', 24 * hour, 16), point('night', 24 * hour - 1, 8), point('day', 0, 4),
  ].join(''))
  const recent = await readStats([root], undefined, { days: 0 })
  assert.equal(recent.hourly?.length, 24)
  assert.equal(recent.hourly?.[0].tokens, 12)
  assert.equal(recent.hourly?.at(-1)?.tokens, 8)
  assert.equal(recent.input, 12)
  assert.deepEqual(recent.models.map(m => [m.model, m.input, m.cached, m.output]), [['night', 8, 4, 4], ['day', 4, 2, 4]])
  assert.equal((await readAudit([root], { days: 0, threadId: 'windows' })).total, 2)
  const annual = await readStats([root], undefined, { days: 365 })
  assert.equal(annual.daily.length, 365)
  assert.equal(annual.input, 60)
  assert.equal((await readStats([root], undefined, { days: 1 })).input, 4)
  assert.equal((await readStats([root])).input, 28)
})

test('response index links only exact, recent, unambiguous thread records and stays server-side', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date().setHours(12, 0, 0, 0) })
  const { root, path } = await fixture()
  const now = Date.now()
  const week = 7 * 86_400_000
  const record = (thread: string | undefined, id: string, time = now, input = 60) =>
    row('token_usage_record', { thread_id: thread, response_id: id, model: 'actual', usage: usage(input, 14) }, time)
  const valid = record('a', 'private-response', now - week + 1)
  await writeFile(path('a'), [
    record('a', 'expired', now - week),
    row('turn_context', { model: 'alias' }, now - week + 1),
    valid, valid, record('b', 'wrong-thread'), record(undefined, 'missing-thread'),
    record('a', 'ambiguous', now), record('a', 'ambiguous', now, 40), record('a', 'shared'),
    record('a', 'future', now + 60_000), snapshot(500, 70),
  ].join(''))
  await writeFile(path('b'), record('b', 'shared'))
  const stats = await readStats([root])
  const audit = await readAudit([root], { threadId: 'a' })
  assert.doesNotMatch(JSON.stringify([stats, audit]), /private-response|responseId|conflict/)
  const index = await readResponseIndex([root])
  assert.equal(index.size, 3)
  assert.equal(index.get('ambiguous'), null)
  assert.equal(index.get('shared'), null)
  assert.deepEqual(index.get('private-response'), {
    threadId: 'a', model: 'actual', at: now - week + 1, input: 60, cached: 30, output: 14,
  })
  assert.equal(estimateUsage(index.get('private-response')!, { actual: { input: 2, cached: 1, output: 5 } }), 0.00016)
  t.mock.timers.tick(2)
  assert.equal((await readResponseIndex([root])).has('private-response'), false)
})

test('filters and audit follow individual responses when the same thread changes accounts', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date().setHours(12, 0, 0, 0) })
  const { root, path } = await fixture()
  const hash = (id: string) => createHash('sha256').update(id).digest('hex')
  const response = (id: string, input: number, model = 'test', thread = 'mixed') => row('token_usage_record', {
    response_id: id, thread_id: thread, model, usage: usage(input, 2),
  })
  await writeFile(path('mixed'), [
    row('session_meta', { model_provider: 'magpie' }), response('a1', 10), response('b1', 20),
    response('a2', 30, 'other'), response('unlinked', 40), response('conflict', 50),
    event('patch_apply_end', { success: true, changes: { 'mixed.ts': {} } }),
  ].join(''))
  await writeFile(path('another'), response('conflict', 60, 'test', 'another'))
  await writeFile(path('legacy'), snapshot(70, 2))
  const owners = new Map([[hash('a1'), 'a'], [hash('a2'), 'a'], [hash('b1'), 'b'], [hash('conflict'), 'a']])
  const prices = { test: { input: 1, cached: 1, output: 1 } }
  const filters = { accountId: 'a', provider: 'magpie', model: 'test', days: 7 }
  const a = await readStats([root], 'mixed', filters, prices, owners)
  assert.equal(a.input, 10)
  assert.equal(a.cost, 12 / 1_000_000)
  assert.deepEqual(a.sessions[0].files, [])
  assert.equal(a.models.length, 1)
  assert.equal(a.daily.reduce((n, d) => n + d.tokens, 0), 12)
  const audit = await readAudit([root], { ...filters, threadId: 'mixed' }, prices, owners)
  assert.equal(audit.total, 1)
  assert.equal(audit.items[0].cost, a.cost)
  const byAccount = (accountId?: string) => readStats([root], 'mixed', { accountId }, prices, owners)
  const all = await byAccount()
  const unknown = await byAccount('unknown')
  assert.equal(unknown.input, 40 + 60 + 70)
  assert.equal(unknown.legacyTokens, 72)
  assert.equal((await byAccount('a')).input + (await byAccount('b')).input + unknown.input, all.input)
  assert.equal((await byAccount('missing')).sessions.length, 0)
  assert.equal((await readStats([root], 'mixed', { accountId: 'unknown' })).input, all.input)
  assert.equal((await readStats([root], 'mixed', { accountId: 'a' })).input, 0)
  assert.equal((await readAudit([root], { threadId: 'mixed', accountId: 'b' }, {}, owners)).items[0].input, 20)
})

test('hiding an owner filters mixed bills, model and provider choices, and leaves the original requests intact', async () => {
  const {root,path}=await fixture()
  const now=Date.now()
  const owners=new Map<string,string>()
  const sample=(thread:string,account:string,id:string,input:number,age:number)=>{
    if (account) owners.set(createHash('sha256').update(id).digest('hex'),account)
    const provider=account==='off'?'private-route':'visible-route'
    return row('session_meta',{model_provider:provider},now-age)+row('token_usage_record',{
      thread_id:thread,response_id:id,model:account==='off'?'private-model':'visible-model',usage:usage(input,2),
    },now-age)
  }
  await writeFile(path('mixed'),sample('mixed','on','a',40,5000)+sample('mixed','off','b',120,4000)+
    event('patch_apply_end',{success:true,changes:{'private-file.ts':{}}}))
  await writeFile(path('hidden'),sample('hidden','off','c',200,3000))
  await writeFile(path('unknown'),sample('unknown','','d',10,2000))
  const prices={'visible-model':{input:1,cached:1,output:1},'private-model':{input:2,cached:2,output:2}}
  const all=await readStats([root],'hidden',{},prices,owners)
  const selection={owners,hidden:new Set(['off'])}
  const view=await readStats([root],'hidden',{},prices,selection)
  assert.equal(view.sessionCount,2)
  assert.equal(view.requests,2)
  assert.equal(view.input,50)
  assert.equal(view.output,4)
  assert.equal(view.cached,25)
  assert.equal(view.cost,54/1e6)
  assert.equal(view.daily.reduce((sum,d)=>sum+d.tokens,0),54)
  assert.deepEqual(view.availableModels,['visible-model'])
  assert.deepEqual(view.providers,['visible-route'])
  assert.doesNotMatch(JSON.stringify(view),/private|hidden/)
  assert.equal(view.sessions.find(s=>s.threadId==='mixed')?.updatedAt,now-5000)
  const audit=await readAudit([root],{threadId:'mixed'},prices,selection)
  assert.equal(audit.total,1)
  assert.equal(audit.items[0].input,40)
  assert.equal((await readStats([root],undefined,{accountId:'off'},prices,selection)).requests,0)
  assert.equal((await readStats([root],undefined,{accountId:'unknown'},prices,selection)).input,10)
  const custom=await readStats([root],undefined,{range:{from:now-6000,to:now-3500}},prices,selection)
  assert.equal(custom.input,40)
  assert.equal(custom.hourly?.reduce((sum,b)=>sum+b.tokens,0),42)
  assert.equal((await readResponseIndex([root])).size,4)
  assert.deepEqual(await readStats([root],'hidden',{},prices,owners),all)
})

test('applies long-context standard rates per response without persisting them as custom prices', async () => {
  const { root, path } = await fixture()
  const model = 'gpt-5.4'
  await writeFile(path('standard'), [
    row('token_usage_record', { model, usage: usage(100_000, 10_000) }),
    row('token_usage_record', { model, usage: usage(400_000, 10_000) }),
  ].join(''))
  const baseline = await readStats([root])
  const audit = await readAudit([root], { threadId: 'standard' })
  assert.deepEqual(baseline.prices, {})
  assert.equal(audit.items[0].cost, 1.325)
  assert.equal(audit.items[1].cost, 0.2875)
  assert.equal(baseline.cost?.toFixed(6), '1.612500')
  const overrides = { [model]: { input: 1, cached: 1, output: 1 } }
  const custom = await readStats([root], undefined, {}, overrides)
  assert.deepEqual(custom.prices, overrides)
  assert.equal(custom.cost?.toFixed(6), '0.520000')
})

test('replayed response in another thread counts once and cannot be assigned even if its digest is known', async () => {
  const { root, path } = await fixture()
  const now = Date.now()
  const record = (id: string, at: number, input: number) => row('token_usage_record', {
    thread_id: id, response_id: 'replay', model: 'billing', usage: usage(input, 2),
  }, at)
  await writeFile(path('original'), record('original', now - 4500, 12))
  await writeFile(path('copied'), record('copied', now, 74))
  const owners = new Map([[createHash('sha256').update('replay').digest('hex'), 'a']])
  const stats = await readStats([root], undefined, {}, {}, owners)
  assert.equal(stats.requests, 1)
  assert.equal(stats.input, 12)
  assert.equal((await readAudit([root], { threadId: 'copied' }, {}, owners)).total, 0)
  assert.equal((await readStats([root], undefined, { accountId: 'a' }, {}, owners)).requests, 0)
  assert.equal((await readStats([root], undefined, { accountId: 'unknown' }, {}, owners)).requests, 1)
  assert.equal((await readResponseIndex([root])).get('replay'), null)
})

test('weekly windows use independent account boundaries, exclude unowned and expired periods, and agree with audit', async t => {
  const now = new Date().setHours(12, 0, 0, 0)
  t.mock.timers.enable({ apis: ['Date'], now })
  const { root, path } = await fixture()
  const hour = 3_600_000, week = 168 * hour
  const owners = new Map<string,string>()
  const resets = new Map([['a', now + week - 12 * hour], ['b', now + week - 72 * hour], ['c', now], ['d', now + week + 1]])
  const at = (account: string, age: number, input: number, id = 'parent') => {
    const response_id = account + age
    if (account) owners.set(createHash('sha256').update(response_id).digest('hex'), account)
    return row('token_usage_record', { response_id, thread_id: id, model: 'test', usage: usage(input, 2) }, now - age)
  }
  await writeFile(path('parent'), [
    row('session_meta', { model_provider: 'magpie' }, now - week),
    at('b', 72 * hour, 14), at('a', 12 * hour + 1, 50), at('a', 12 * hour, 12),
    at('', 11 * hour, 100), at('c', 7 * hour, 200), at('d', 3 * hour, 300), at('a', 0, 18),
  ].join(''))
  await writeFile(path('child'), [
    row('session_meta', { model_provider: 'CodexPlusPlus', parent_thread_id: 'parent' }, now - week),
    at('b', 14 * hour, 22, 'child'),
  ].join(''))
  const weekly = { weekly: true }
  const one = await readStats([root], undefined, { ...weekly, accountId: 'a' }, {}, { owners, resets })
  assert.equal(one.input, 30)
  assert.equal(one.weekly?.windows[0].start, now - 12 * hour)
  assert.equal(one.weekly?.unassignedTokens, 0)
  assert.equal(one.weekly?.missingWindowTokens, 0)
  const all = await readStats([root], undefined, weekly, {}, { owners, resets })
  assert.equal(all.input, 66)
  assert.equal(all.weekly?.windows.length, 2)
  assert.equal(all.weekly?.unassignedTokens, 102)
  assert.equal(all.weekly?.missingWindowTokens, 504)
  const hidden = { owners,resets,hidden:new Set(['b','c']) }
  const visible = await readStats([root],undefined,weekly,{},hidden)
  assert.equal(visible.input,30)
  assert.deepEqual(visible.weekly?.windows,one.weekly?.windows)
  assert.equal(visible.weekly?.missingWindowTokens,302)
  assert.equal(visible.weekly?.unassignedTokens,102)
  assert.equal(visible.hourly?.[0].at,now-12*hour)
  assert.equal((await readStats([root],undefined,{scope:'subagent'}, {},hidden)).sessionCount,0)
  assert.equal(all.hourly?.reduce((n, b) => n + b.tokens, 0), all.input + all.output)
  assert.equal(all.hourly?.[0].at, now - 72 * hour)
  assert.equal(all.hourly?.at(-1)?.end, now)
  const audit = await readAudit([root], { ...weekly, threadId:'parent' }, {}, { owners, resets })
  assert.equal(audit.total, 3)
  const children = await readStats([root], undefined, { ...weekly, scope:'subagent' }, {}, { owners, resets })
  assert.equal(children.input, 22)
  assert.equal(children.sessions.length, 1)
  assert.equal((await readAudit([root], { ...weekly, scope:'main', threadId:'child' }, {}, { owners, resets })).total, 0)
  assert.equal((await readStats([root], undefined, { ...weekly, accountId:'unknown' }, {}, { owners, resets })).input, 0)
  assert.equal((await readStats([root], 'parent', weekly)).sessions.length, 0)
})

test('ranking is applied before the display limit, including older high-volume or high-cost sessions', async () => {
  const { root, path } = await fixture()
  await Promise.all(Array.from({ length: 51 }, (_, i) => writeFile(path('tiny-' + i), snapshot(4, 2))))
  const big = (model: string, input: number) => row('token_usage_record', {
    response_id: model, model, usage: usage(input, 2),
  }, Date.now() - 86_400_000)
  await writeFile(path('expensive'), big('paid', 12))
  await writeFile(path('large'), big('free', 1000))
  const rates = { paid:{ input: 2, cached: 2, output: 2 }, free:{ input: 0, cached: 0, output: 0 } }
  const recent = await readStats([root], undefined, { sort:'recent' }, rates)
  assert.equal(recent.sessionCount, 53)
  assert.equal(recent.sessions.length, 50)
  assert.equal(recent.sessions.some(s => s.threadId === 'large'), false)
  assert.equal((await readStats([root], undefined, { sort:'tokens' }, rates)).sessions[0].threadId, 'large')
  assert.equal((await readStats([root], undefined, { sort:'cost' }, rates)).sessions[0].threadId, 'expensive')
})
