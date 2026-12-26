import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as zlib from 'node:zlib'
import type { Identity } from '../shared/types.ts'
import { nativeHistory } from '../server/capacity/native.ts'

const now = Date.now()
const at = now - 3000
const reset = Math.floor(now / 1000) + 3600
const owner = { chatgpt_account_id: 'wk-private', chatgpt_user_id: 'member-private' }
const empty = { points: [], requests: [] }

function identity(id = 'a', workspaceId = owner.chatgpt_account_id, chatgptUserId = owner.chatgpt_user_id): Identity {
  return { id, credentials: [{ kind: 'chatgpt', source: 'codex', ref: 'private', workspaceId, chatgptUserId }] }
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'codex-console-native-'))
  const day = new Date(now).toISOString().slice(0, 10)
  const sessions = join(root, 'sessions', ...day.split('-'))
  const archive = join(root, 'archived_sessions')
  await mkdir(sessions, { recursive: true })
  await mkdir(archive)
  return {
    root,
    path: (thread = 'a', archived = false) => join(archived ? archive : sessions, 'rollout-' + day + 'T11-22-33-' + thread + '.jsonl'),
  }
}

function row(type: string, payload: object, time = at) {
  return JSON.stringify({ timestamp: new Date(time).toISOString(), type, payload }) + '\n'
}

function meta(thread = 'a', provider = 'openai', fields = {}) {
  return row('session_meta', {
    id: thread, model_provider: provider, creator_account_id: owner.chatgpt_account_id,
    creator_user_id: owner.chatgpt_user_id, ...fields,
  })
}

const context = (turn_id: string, fields = owner) => row('turn_context', { turn_id, ...fields })
const request = (response_id: string, turn_id = 't', thread_id = 'a', time = at) =>
  row('token_usage_record', { thread_id, turn_id, response_id, model: 'fixture',
    usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 30 } }, time)
const quota = (limit_id = 'codex') => row('event_msg', {
  type: 'token_count', rate_limits: {
    limit_id, primary: { window_minutes: 300, used_percent: 23.5, resets_at: reset },
    secondary: { window_minutes: 10080, used_percent: 15, resets_at: reset },
  },
})

test('native observations require thread, workspace, user and turn attribution, without exposing session metadata', async () => {
  const { root, path } = await fixture()
  const text = meta() + row('response_item', { text: 'private' }) + context('t') +
    request('r') + request('r') + request('inherited', 't', 'another') + quota() + quota() + quota('other') +
    request('old', 't', 'a', now - 8 * 86_400_000) + request('future', 't', 'a', now + 1)
  await writeFile(path(), text)
  await writeFile(path('a', true), text)
  const result = await nativeHistory([identity()], now, root)
  assert.deepEqual(result.requests, [{ id: 'a', at, requestId: 'r', input: 100, cached: 40, output: 30, model: 'fixture' }])
  assert.deepEqual(result.points, [
    { id: 'a', at, minutes: 300, used: 23.5, resetAt: reset * 1000 },
    { id: 'a', at, minutes: 10080, used: 15, resetAt: reset * 1000 },
  ])
  assert.doesNotMatch(JSON.stringify(result), /private/)
  assert.deepEqual(await nativeHistory([identity('b', 'other')], now, root), empty)
  assert.deepEqual(await nativeHistory([identity('b', undefined, 'another-member')], now, root), empty)
  assert.deepEqual(await nativeHistory([identity(), identity('duplicate')], now, root), empty)
})

test('immutable creator metadata cannot authorize a resumed turn or a gateway session', async () => {
  const { root, path } = await fixture()
  await writeFile(path(), meta() + row('turn_context', { turn_id: 't' }) + request('r') + quota())
  await writeFile(path('b'), meta('b', 'magpie') + context('t') + request('gateway', 't', 'b') + quota())
  await writeFile(path('c'), meta('c') + context('t') + request('other', 't', 'c') +
    row('event_msg', { type: 'thread_settings_applied', thread_settings: { model_provider_id: 'CodexPlusPlus' } }))
  assert.deepEqual(await nativeHistory([identity()], now, root), empty)
  await appendFile(path(), context('next') + request('r2', 'next') +
    row('event_msg', { type: 'turn_complete' }) + row('turn_context', { turn_id: 'resumed' }) +
    request('unknown', 'resumed') + quota())
  const result = await nativeHistory([identity()], now, root)
  assert.deepEqual(result.requests.map(r => r.requestId), ['r2'])
  assert.equal(result.points.length, 0)
})

test('incomplete append is resumed once and new conflicting identity invalidates cached evidence', async () => {
  const { root, path } = await fixture()
  const next = request('two')
  await writeFile(path(), meta() + context('t') + request('one') + next.slice(0, -5))
  assert.equal((await nativeHistory([identity()], now, root)).requests.length, 1)
  await appendFile(path(), next.slice(-5) + quota())
  const results = await Promise.all([nativeHistory([identity()], now, root), nativeHistory([identity()], now, root)])
  assert.deepEqual(results[0], results[1])
  assert.deepEqual(results[0].requests.map(item => item.requestId), ['one', 'two'])
  await appendFile(path(), context('bad', { ...owner, chatgpt_user_id: 'other' }) + request('three', 'bad'))
  assert.deepEqual(await nativeHistory([identity()], now, root), empty)
})

test('a response cannot lend its authenticated scope to rate headers on a different turn', async () => {
  const { root, path } = await fixture()
  const header = (turn_id: string, extra: object) => row('event_msg', {
    type: 'token_count', turn_id,
    rate_limits: { ...extra, secondary: { window_minutes: 10080, used_percent: 12, resets_at: reset } },
  })
  await writeFile(path(), meta() + context('t') + request('verified') +
    request('resumed', 'new') + quota() + header('new', owner) + request('resumed-approved', 'new'))
  const data = await nativeHistory([identity()], now, root)
  assert.deepEqual(data.requests.map(r => r.requestId), ['verified', 'resumed-approved'])
  assert.deepEqual(data.points.map(p => p.used), [12])
  await appendFile(path(), header('new', { ...owner, account_id: 'mismatched' }))
  assert.deepEqual(await nativeHistory([identity()], now, root), empty)
})

test('compressed archives are read once per response', { skip: !zlib.zstdCompressSync }, async () => {
  const { root, path } = await fixture()
  await writeFile(path('a', true) + '.zst', zlib.zstdCompressSync(meta() + context('t') + request('r')))
  await writeFile(path('b'), meta('b') + context('t') + request('r', 't', 'b') + request('next', 't', 'b'))
  const data = await nativeHistory([identity()], now, root)
  assert.deepEqual(data.requests.map(r => r.requestId).sort(), ['next', 'r'])
})
