import assert from 'node:assert/strict'
import { mkdir,mkdtemp, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Identity } from '../shared/types.ts'
import { magpieHistory,magpieArchive } from '../server/capacity/magpie.ts'

const now = Date.parse('2026-12-26T16:00:00Z')
const minute = 60_000
const iso = (delta: number) => new Date(now + delta * minute).toISOString()
const login = { id: 'mag-a', agent: 'codex', user: 'User@example.test · Team' }
const historyKey = 'codex|user@example.test · team'
const weekly = { at: iso(-5), left: 81.85, start: iso(120 - 10080), resetsAt: iso(120) }
const hourly = { at: iso(-5), left: 42, start: iso(90 - 300), resetsAt: iso(90) }
const usage = {
  provider: 'codex', providerAccount: login.user, status: 200, response_id: 'resp_a',
  t: iso(-4), model: 'gateway/test', in: 120, out: 40, cache_read: 300, cache_write: 6, reasoning: 9,
}

function identity(id: string, pin: string, email = 'user@example.test'): Identity {
  return { id, credentials: [{
    kind: 'chatgpt', source: 'magpie', ref: id, workspaceId: 'workspace-' + id, email, gatewayIds: [pin],
  }] }
}

async function fixture(logins: object[], records: object[], timeline: object) {
  const root = await mkdtemp(join(tmpdir(), 'codex-console-magpie-'))
  await writeFile(join(root, 'logins.json'), JSON.stringify(logins))
  await writeFile(join(root, 'usage.jsonl'), records.map(r => JSON.stringify(r)).join('\n') + '\n{"broken":')
  await writeFile(join(root, 'quota-history.json'), JSON.stringify(timeline))
  return root
}

test('uses the answering login, adds uncached and cached tokens, and keeps only active unambiguous windows', async () => {
  const root = await fixture([login], [
    { ...usage, session_account: 'wrong', agent: 'any' }, usage,
    { ...usage, providerAccount: 'user@example.test', response_id: 'no-team' },
    { ...usage, providerAccount: login.id, response_id: 'pin-is-not-user' },
    { ...usage, providerAccount: undefined, session_account: login.user, response_id: 'wrong' },
  ], {
    [historyKey]: {
      '7 days': [weekly, weekly, hourly, { ...weekly, at: iso(5) }, { ...weekly, left: -1, at: iso(-9) },
        { at: iso(-40), left: 12, resetsAt: iso(-1), start: iso(-10081) }],
      '5 hours': [hourly, weekly], 'Another pool · 7 days': [weekly],
    },
    'codex|user@example.test': { '7 days': [{ ...weekly, left: 5 }] },
  })
  const data = await magpieHistory([identity('a', login.id)], now, root)
  assert.deepEqual(data.points, [
    { id: 'a', at: now - 5 * minute, used: 18.15, resetAt: now + 120 * minute, minutes: 10080 },
    { id: 'a', at: now - 5 * minute, used: 58, resetAt: now + 90 * minute, minutes: 300 },
  ])
  assert.deepEqual(data.requests, [
    { id: 'a', at: now - 4 * minute, model: 'gateway/test', requestId: 'resp_a', input: 426, cached: 300, output: 40 },
  ])
  assert.doesNotMatch(JSON.stringify(data), /example\.test|mag-a/)
})

test('rejects same email across workspaces, conflicting login ids and unresolved workspace identity', async () => {
  const timeline = { [historyKey]: { '7 days': [weekly] } }
  const root = await fixture([login], [usage], timeline)
  const a = identity('a', login.id)
  const noWorkspace = identity('missing', login.id)
  noWorkspace.credentials[0].workspaceId = undefined
  for (const accounts of [
    [a, identity('b', 'different-login')],
    [a, identity('b', login.id, 'another@example.test')],
    [identity('wrong', login.id, 'unrelated@example.test')],
    [noWorkspace],
  ]) assert.deepEqual(await magpieHistory(accounts, now, root), { points: [], requests: [] })
  const conflict = await fixture([login, { ...login, id: 'disabled', hidden: true, user: 'user@example.test' }], [usage], timeline)
  assert.deepEqual(await magpieHistory([a], now, conflict), { points: [], requests: [] })
})

test('drops conflicting evidence and unsuccessful, reported, stale or incomplete calls', async () => {
  const invalid = [
    { status: 429 }, { source: 'reported' }, { err: 'not used' }, { cache_read: -1 },
    { provider: 'other' }, { rejected: true }, { handed_on: true }, { providerKeyId: 'key' },
    { cache_unknown: true }, { t: iso(-10081) }, { t: iso(1) }, { out: 0.5 },
  ]
  const root = await fixture([login], [
    ...invalid.map((bad, index) => ({ ...usage, response_id: 'ignored-' + index, ...bad })),
    usage, { ...usage, out: 42 }, { ...usage, response_id: undefined },
  ], { [historyKey]: { '7 days': [weekly, { ...weekly, left: 11 }] } })
  assert.deepEqual(await magpieHistory([identity('a', login.id)], now, root), { points: [], requests: [] })
})

test('an expired former address links archived responses to the same user and workspace, not a sibling workspace',async()=>{
  const profile=(user:string,workspace:string)=>{
    const claims={email:user,sub:'legacy-sub',exp:20,'https://api.openai.com/auth':{
      chatgpt_account_id:workspace,chatgpt_user_id:'stable-user',chatgpt_plan_type:'plus',
    }}
    const token='fixture.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.mock'
    return {agent:'codex',user,id:'saved-'+workspace,lapsed:'expired',
      auth:{tokens:{access_token:token,id_token:token,account_id:workspace}}}
  }
  const old=profile('former@example.invalid','personal')
  const other=profile('work@example.invalid','organization')
  const current:Identity={id:'active',credentials:[{source:'codex',kind:'chatgpt',ref:'new',email:'new@example.invalid',
    userId:'new-sub',chatgptUserId:'stable-user',workspaceId:'personal',plan:'plus'}]}
  const at=now-40*86400000
  const root=await fixture([old,other],[],{})
  const dir=join(root,'usage-archive')
  await mkdir(dir)
  const rows=['eligible','sibling','wrong-usage','duplicate','duplicate','no-proof'].map((response_id,i)=>({
    ...usage,providerAccount:i===1?other.user:old.user,t:new Date(at).toISOString(),response_id,ms:1200,
    out:i===4?43:40,
  }))
  await writeFile(join(dir,'usage-000001.jsonl.gz'),gzipSync(rows.map(r=>JSON.stringify(r)).join('\n')))
  const actual=new Map(rows.slice(0,4).map(r=>[r.response_id,{
    at:at+1200,threadId:'thread',model:'model',input:426,cached:300,output:r.response_id==='wrong-usage'?20:40,
  }]))
  const result=await magpieArchive([current],actual,now,root)
  const digest=(r:string)=>createHash('sha256').update(r).digest('hex')
  assert.equal(result.verified.get(digest('eligible')),current.id)
  assert.equal(result.verified.get(digest('wrong-usage')),'')
  assert.equal(result.verified.get(digest('duplicate')),'')
  assert.equal(result.verified.has(digest('sibling')),false)
  assert.equal(result.verified.has(digest('no-proof')),false)
  assert.equal((await magpieArchive([current,{...current,id:'ambiguous'}],actual,now,root)).verified.size,0)
  assert.equal((await magpieArchive([{id:'mismatch',credentials:[{...current.credentials[0],chatgptUserId:'another'}]}],actual,now,root)).verified.size,0)
})
