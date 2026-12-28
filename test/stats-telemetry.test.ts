import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { telemetryRpc } from '../shared/telemetry.ts'
import { readTelemetry } from '../server/stats/telemetry.ts'
import { readStats } from '../server/stats/index.ts'
import { gatewayTimings, type Timings } from '../server/stats/timings.ts'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'console-telemetry-'))
  for (const name of ['sessions', 'magpie', 'plus']) await mkdir(join(root, name))
  const file = join(root, 'sessions', 'rollout-2026-12-01T01-01-01-thread.jsonl')
  return { root, file }
}

const now = Date.now() - 20_000
const row = (type: string, payload: object, ms = 0) =>
  JSON.stringify({ timestamp: new Date(now + ms).toISOString(), type, payload }) + '\n'
const event = (type: string, payload: object = {}, ms = 0) => row('event_msg', { type, turn_id: 't', ...payload }, ms)
const use = { input_tokens: 140, cached_input_tokens: 60, output_tokens: 50, reasoning_output_tokens: 5, total_tokens: 190 }
const response = (id: string, ms = 1000, other = {}) => row('token_usage_record', {
  response_id: id, thread_id: 'thread', turn_id: 't', model: 'test', usage: use, ...other,
}, ms)

test('separates turn and request latency and deduplicates compaction notifications', async () => {
  const { root, file } = await fixture()
  const timings: Timings = new Map([['private-response', {
    output: 50, input: 140, duration: 750, ttft: 250, retries: 1, success: true,
  }]])
  await writeFile(file, [
    event('task_started'), response('private-response'),
    event('task_complete', { time_to_first_token_ms: 300, duration_ms: 2800 }, 2800),
    event('task_started', { turn_id: 'c' }, 3000),
    response('private-compaction', 4000, { turn_id: 'c' }),
    row('compacted', { compaction_response_id: 'private-compaction', message: 'private-prompt' }, 4100),
    event('context_compacted', { turn_id: 'c' }, 4200),
    event('task_complete', { turn_id: 'c', error: { message: 'private-error' } }, 4500),
    event('token_count', { info: { last_token_usage: use, model_context_window: 512 } }, 5000),
  ].join(''))
  const summary = telemetryRpc.output.parse(await readTelemetry([root], { threadId: 'thread', offset: 0 }, timings))
  assert.equal(summary.models[0].turns, 2)
  assert.equal(summary.models[0].failed, 1)
  assert.equal(summary.models[0].traced, 1)
  assert.equal(summary.models[0].retries, 1)
  assert.equal(summary.models[0].firstToken, 250)
  assert.equal(summary.models[0].turnFirstToken, 300)
  assert.equal(summary.models[0].speed, 100)
  assert.equal(summary.compactions, 1)
  assert.equal(summary.audit[0].compacted, true)
  assert.equal(summary.audit[1].turnMs, 2800)
  assert.equal(summary.audit[1].generationMs, 500)
  assert.equal(summary.context?.cached, 60)
  assert.doesNotMatch(JSON.stringify(summary), /private|responseId|turn_id|threadId/)
  const owners = new Map([[createHash('sha256').update('private-response').digest('hex'), 'a']])
  const filtered = await readTelemetry([root], { threadId: 'thread', accountId: 'a' }, timings, owners)
  assert.equal(filtered.models[0].turns, 1)
  assert.equal(filtered.models[0].failed, 0)
  assert.equal(filtered.recent.length, 1)
  assert.equal(filtered.compactions, 0)
  assert.equal(filtered.context, undefined)
})

test('hidden requests cannot supply session speed, audit, compactions or health in a mixed thread',async()=>{
  const {root,file}=await fixture()
  await writeFile(file,[
    event('task_started'),response('shown'),event('task_complete',{duration_ms:1600},1600),
    event('task_started',{turn_id:'h'},2000),response('ignored',3000,{turn_id:'h',model:'hidden-model'}),
    row('compacted',{compaction_response_id:'ignored'},3100),
    event('task_complete',{turn_id:'h',error:{message:'error'},duration_ms:1500},3500),
    event('token_count',{info:{last_token_usage:use,model_context_window:512}},3600),
  ].join(''))
  const owners=new Map([[createHash('sha256').update('ignored').digest('hex'),'excluded']])
  const timings:Timings=new Map([['shown',{duration:1100,ttft:100,output:50,success:true}],['ignored',{duration:250,ttft:50,output:50,success:true}]])
  const options={threadId:'thread',offset:0}
  const view=await readTelemetry([root],options,timings,{owners,hidden:new Set(['excluded'])})
  assert.equal(view.summary?.speed,50)
  assert.equal(view.summary?.input,use.input_tokens)
  assert.equal(view.summary?.requests,1)
  assert.equal(view.audit.length,1)
  assert.equal(view.recent.length,1)
  assert.deepEqual(view.models.map(m=>[m.model,m.turns,m.failed]),[['test',1,0]])
  assert.equal(view.compactions,0)
  assert.equal(view.context,undefined)
  assert.equal((await readTelemetry([root],options,timings,owners)).summary?.requests,2)
})

test('no per-request speed from turn duration or mismatched gateway counts', async () => {
  const { root, file } = await fixture()
  await writeFile(file, [
    event('task_started'), response('a'), response('b', 1500),
    event('task_complete', { duration_ms: 2000, time_to_first_token_ms: 500 }, 2000),
    event('task_started', { turn_id: 'other' }, 2500),
    response('c', 3000, { turn_id: 'other' }),
    event('turn_aborted', { turn_id: 'other', reason: 'interrupted' }, 3500),
  ].join(''))
  const timings: Timings = new Map([
    ['a', { success: true, duration: 500, ttft: 200, output: 22 }],
    ['b', { success: true, duration: 500, ttft: 200, threadId: 'otherThread' }],
    ['c', { success: true, duration: 500, ttft: 200, visibleOnly: true, output: 50 }],
  ])
  const result = await readTelemetry([root], { threadId: 'thread' }, timings)
  assert.equal(result.models[0].turns, 1)
  assert.equal(result.models[0].turnFirstToken, 500)
  assert.equal(result.models[0].traced, 1)
  assert.ok(result.recent.every(r => !r.speed && !r.turnTtft))
  const map = new Map([[createHash('sha256').update('a').digest('hex'), 'login']])
  const partial = await readTelemetry([root], { threadId: 'thread', accountId: 'login' }, timings, map)
  assert.equal(partial.models[0].turns, 0)
  timings.set('c', { success: true, duration: 800, ttft: 200, firstText: 300, visibleOnly: true, output: 50 })
  const visible = await readTelemetry([root], { threadId: 'thread' }, timings)
  assert.equal(visible.recent.at(-1)?.visibleOnly, true)
  assert.equal(visible.recent.at(-1)?.speed, 90)
  assert.equal(visible.models[0].speed, 90)
})

test('gateway measurements use only finished local records with explicit response ids', async () => {
  const { root } = await fixture()
  const env = { XDG_CONFIG_HOME: root, CODEX_PLUS_STATE_DIR: join(root, 'plus') }
  const plus = { finalResponseId: 'a', threadId: 'test', autoRetries: 2, durationMs: 800,
    firstTokenMs: 200, usage: { inputTokens: 20, outputTokens: 40 }, success: true }
  const magpie = { provider: 'codex', response_id: 'b', status: 200, tries: 2, ms: 2000, ttft_ms: 160,
    in: 20, cache_read: 80, out: 10 }
  const encode = (records: object[]) => records.map(r => JSON.stringify(r)).join('\n') + '\n{"broken":'
  await writeFile(join(root, 'plus', 'request-log.jsonl'), encode([plus, { ...plus, state: 'running', finalResponseId: 'tmp' }]))
  await writeFile(join(root, 'magpie', 'usage.jsonl'), encode([
    magpie, { ...magpie, response_id: 'tmp', source: 'reported' },
    { ...magpie, response_id: 'error', status: 429 }, { ...magpie, response_id: 'collision' },
    { ...magpie, response_id: 'collision' },
  ]))
  const result = await gatewayTimings()(env, root)
  assert.equal(result.size, 4)
  assert.equal(result.get('a')?.ttft, 200)
  assert.equal(result.get('a')?.retries, 2)
  assert.equal(result.get('b')?.input, 100)
  assert.equal(result.get('b')?.retries, 1)
  assert.equal(result.get('error')?.success, false)
  assert.equal(result.get('collision'), null)
})

test('weekly timing bins, audit and model health exclude calls from earlier windows and other accounts', async t => {
  const end = now + 5000
  t.mock.timers.enable({ apis: ['Date'], now: end })
  const { root, file } = await fixture()
  const timings: Timings = new Map([
    ['early', { output: 50, duration: 2010, ttft: 10, retries: 3, success: true }],
    ['included', { output: 50, duration: 700, ttft: 200, retries: 0, success: true }],
    ['other', { output: 50, duration: 600, ttft: 500, retries: 0, success: true }],
  ])
  await writeFile(file, [
    event('task_started'), response('early', 100), response('included', 1000), response('other', 2000),
    event('task_complete', { time_to_first_token_ms: 10, duration_ms: 4000 }, 4000),
  ].join(''))
  const owners = new Map([...timings.keys()].map(id => [
    createHash('sha256').update(id).digest('hex'), id === 'other' ? 'b' : 'a',
  ]))
  const resets = new Map([['a', now + 500 + 7 * 86_400_000], ['b', now + 7 * 86_400_000]])
  const input = { threadId: 'thread', weekly: true, accountId: 'a', offset: 0 }
  const summary = await readStats([root], 'thread', input, {}, { owners, resets }, timings)
  const trace = await readTelemetry([root], input, timings, { owners, resets })
  assert.equal(summary.hourly?.[0].speed, 100)
  assert.equal(summary.hourly?.[0].ttft, 200)
  assert.equal(summary.hourly?.[0].cached, 60)
  assert.equal(summary.daily.find(d => d.tokens)?.speed, 100)
  assert.equal(summary.daily.find(d => d.tokens)?.input, 140)
  assert.equal(trace.audit.length, 1)
  assert.equal(trace.audit[0].ttft, 200)
  assert.equal(trace.models[0].speed, 100)
  assert.equal(trace.models[0].turns, 0)
  assert.equal(trace.models[0].retries, 0)
})
