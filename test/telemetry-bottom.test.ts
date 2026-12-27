import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readTelemetry } from '../server/stats/telemetry.ts'
import { invalidateStats, readStats } from '../server/stats/index.ts'
import { gatewayTimings, readGatewayTimings, type Timings } from '../server/stats/timings.ts'
import { telemetryRpc } from '../shared/telemetry.ts'

const now = Date.now() - 60_000
const row = (type: string, payload: object, offset = 0) =>
  JSON.stringify({ type, timestamp: new Date(now + offset).toISOString(), payload }) + '\n'
const usage = { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 100, reasoning_output_tokens: 40 }
const call = (id: string, ms: number) => row('token_usage_record', {
  thread_id: 'thread', response_id: id, model: 'relay/example', usage,
}, ms)
const snapshot = (ms: number) => row('event_msg', {
  type: 'token_count', info: { last_token_usage: usage, model_context_window: 32000 },
}, ms)
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'console-bottom-'))
  await mkdir(join(root, 'sessions'))
  const file = join(root, 'sessions', 'rollout-2026-12-01T01-01-01-thread.jsonl')
  const read = async (timings: Timings = new Map()) =>
    telemetryRpc.output.parse(await readTelemetry([root], { threadId: 'thread' }, timings))
  return { root, file, read }
}

test('conversation timing is weighted across the full session, independent of the recent chart and compression', async () => {
  const { file, read, root } = await fixture()
  const calls = Array.from({ length: 30 }, (_, i) => call('r' + i, i * 1000))
  calls[3] += row('compacted', { compaction_response_id: 'r3' }, 3010)
  calls[19] += row('compacted', { compaction_response_id: 'r19' }, 19010)
  await writeFile(file, calls.join(''))
  const result = await read(new Map([
    ['r0', { success: true, duration: 1200, ttft: 200, output: 100 }],
    ['r3', { success: true, duration: 210, ttft: 200, output: 100 }],
    ['r29', { success: true, duration: 900, ttft: 300, output: 100, visibleOnly: true, firstText: 400 }],
  ]))
  const summary = result.summary!
  assert.equal(summary.requests, (await readStats([root], 'thread')).sessions[0].requests)
  assert.equal(summary.cached, 30 * 400)
  assert.equal(summary.peak, 120)
  assert.equal(summary.speed, 160000 / 1500)
  assert.equal(summary.firstToken, 250)
  assert.equal(summary.samples, 2)
  assert.equal(result.recent.slice(-20)[0].at, now + 10000)
  assert.equal(result.compactions, 2)
  assert.equal(result.lastCompactionCall, 18)
})

test('context estimates stay local, sum to the observed total and restart after compaction', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: now + 60_000 })
  const { root, file, read } = await fixture()
  const msg = (text: string, role = 'user') => ({ type: 'message', role, content: [{ type: 'input_text', text }] })
  const items = [
    msg('private-message'), msg('<paseo_context>private-injection', 'developer'),
    msg('# AGENTS.md instructions'), msg('<skill>private-skill'), msg('<subagent_notification>private-agent'),
    { type: 'function_call', name: 'mcp__private__tool', call_id: 'call', arguments: '{}' },
    { type: 'function_call_output', call_id: 'call', output: 'private-mcp' },
    { type: 'custom_tool_call', name: 'private-tool', input: 'private-argument' },
  ]
  await writeFile(file, row('session_meta', { id: 'thread', base_instructions: { text: 'private-system' } })
    + items.map(p => row('response_item', p)).join('') + snapshot(1000))
  const result = await read()
  const values = Object.values(result.categories!)
  assert.equal(values.reduce((a, b) => a + b), 1100)
  assert.ok(values.every(n => n > 0))
  assert.doesNotMatch(JSON.stringify(result), /private|arguments|call_id|developer/)
  const filtered = await readTelemetry([root], { threadId: 'thread', accountId: 'unknown' }, new Map())
  assert.equal(filtered.categories, undefined)
  await appendFile(file, row('compacted', { replacement_history: [msg('private-summary')] }, 1200)
    + snapshot(1500) + row('response_item', msg('<skill>private-after-snapshot'), 1800))
  t.mock.timers.tick(11000)
  const after = await read()
  assert.ok(after.categories!.messages > 0)
  assert.equal(after.categories?.mcp, 0)
  assert.equal(after.categories?.skills, 0)
  assert.equal(after.categories?.tools, 0)
  assert.equal(after.categories?.rules, 0)
})

test('nested gateway timing requires one matching response with an enclosing interval and equal token counts', async () => {
  const { file, root, read } = await fixture()
  const env = { CODEX_PLUS_STATE_DIR: join(root, 'plus'), XDG_CONFIG_HOME: root }
  await mkdir(join(root, 'magpie'))
  await mkdir(env.CODEX_PLUS_STATE_DIR)
  const outer = {
    threadId: 'thread', success: true, startedAtMs: now, durationMs: 1000, firstTokenMs: 500,
    usage: { inputTokens: 1000, cachedTokens: 400, outputTokens: 100 },
  }
  const inner = {
    provider: 'codex', t: new Date(now + 100).toISOString(), ms: 800, ttft_ms: 100,
    status: 200, in: 600, cache_read: 400, out: 100,
  }
  const variants = [{}, { ms: 1100 }, { out: 1 }, { in: 700, cache_read: 300 }, { status: 429 }, { t: undefined }]
  const encode = (value: object) => JSON.stringify(value) + '\n'
  await writeFile(file, variants.map((_, i) => call('r' + i, 1000 + i)).join(''))
  await writeFile(join(root, 'plus', 'request-log.jsonl'), variants.map((_, i) =>
    encode({ ...outer, finalResponseId: 'r' + i })).join(''))
  await writeFile(join(root, 'magpie', 'usage.jsonl'), variants.map((patch, i) =>
    encode({ ...inner, response_id: 'r' + i, ...patch })).join(''))
  const result = await read(await gatewayTimings()(env, root))
  assert.equal(result.summary?.samples, 1)
  assert.equal(result.summary?.speed, 200)
  assert.equal(result.summary?.firstToken, 500)
})

test('turn completion refreshes both timing and usage; secondary compaction notices clear stale context once', async () => {
  const { file, root, read } = await fixture()
  const env = { CODEX_PLUS_STATE_DIR: root, XDG_CONFIG_HOME: root }
  const timing = () => readGatewayTimings(env, root)
  await writeFile(file, call('before', 1000) + snapshot(1050))
  assert.equal((await read(await timing())).context?.input, 1000)
  await appendFile(file, row('event_msg', { type: 'context_compacted' }, 1500)
    + row('event_msg', { type: 'item_completed', item: { type: 'ContextCompaction' } }, 1501)
    + call('after', 2500))
  await writeFile(join(root, 'request-log.jsonl'), JSON.stringify({
    threadId: 'thread', finalResponseId: 'after', success: true, durationMs: 1250, firstTokenMs: 250,
    usage: { inputTokens: 1000, cachedTokens: 400, outputTokens: 100 },
  }) + '\n')
  invalidateStats()
  const result = await read(await timing())
  assert.equal(result.summary?.requests, 2)
  assert.equal(result.summary?.speed, 100)
  assert.equal(result.context, undefined)
  assert.equal(result.compactions, 1)
  assert.equal(result.lastCompactionCall, 1)
})
