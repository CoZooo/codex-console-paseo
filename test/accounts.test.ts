import assert from 'node:assert/strict'
import { test } from 'node:test'
import { discover, groupAccounts } from '../server/accounts/index.ts'
import { matchesSource } from '../shared/identity.ts'
import { Directory, isVisible, shownAccount } from '../server/routing.ts'
import type { Credential } from '../shared/types.ts'

const now = Date.UTC(2026, 11, 26)
const email = 'person@example.invalid'
const toDate = (offset: number) => new Date(now + offset).toISOString()

function jwt(data: object) {
  return 'synthetic.' + Buffer.from(JSON.stringify(data)).toString('base64url') + '.test'
}

function login(sub: string, workspace: string, sequence = 0) {
  return {
    auth_mode: 'chatgpt',
    tokens: {
      account_id: workspace,
      id_token: jwt({ email, sub, 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' } }),
      access_token: jwt({ sub, exp: now / 1000 + 3600, sequence }),
      refresh_token: 'never-return-this',
    },
  }
}

function fixture(files: Record<string, unknown>, env: NodeJS.ProcessEnv = {}) {
  return discover({
    home: '/fixture',
    env,
    now,
    async read(path) {
      if (!(path in files)) throw Object.assign(new Error(path), { code: 'ENOENT' })
      const value = files[path]
      if (value instanceof Error) throw value
      return typeof value === 'string' ? value : JSON.stringify(value)
    },
  })
}

test('one identity across all three sources remains visible under every matching filter', async () => {
  const { credentials, issues } = await fixture({
    '/fixture/.codex/auth.json': { ...login('u', 'team'), other_sessions: [login('u', 'personal')] },
    '/fixture/.codex-session-delete/gateway.json': {
      providers: [{ relay: {
        id: 'p', relayMode: 'official', authContents: JSON.stringify(login('u', 'team', 1)),
        accounts: [{ id: 'a2', authContents: JSON.stringify(login('different-user', 'team')) }],
      } }],
    },
    '/fixture/.config/magpie/logins.json': [
      { agent: 'codex', id: 'member', user: email, auth: login('u', 'team', 2) },
      { agent: 'claude', auth: login('ignored', 'team') },
    ],
  })
  assert.deepEqual(issues, [])
  assert.equal(credentials.length, 5)
  assert.ok(!JSON.stringify(credentials).includes('never-return-this'))
  const accounts = groupAccounts(credentials)
  assert.equal(accounts.length, 3)
  const views = accounts.map(group => ({ sources: group.credentials.map(login => login.source) }))
  assert.deepEqual(views[0].sources, ['codex', 'codex-plus', 'magpie'])
  assert.equal(views.filter(account => matchesSource(account, 'all')).length, 3)
  assert.equal(views.filter(account => matchesSource(account, 'magpie')).length, 1)
  assert.equal(views.filter(account => matchesSource(account, 'codex-plus')).length, 2)
  assert.equal(views.filter(account => matchesSource(account, 'codex')).length, 2)
  assert.equal(groupAccounts([credentials[4]])[0].id, accounts[0].id)
  assert.equal(accounts[0].credentials[0].expiresAt, now + 3_600_000)
  assert.deepEqual(credentials.slice(2).map(c => c.gatewayIds), [['p'], ['p~a2'], ['member']])
  assert.equal(credentials[0].scope, 'https://auth.openai.com|u|team')
})

test('missing claims cannot bridge shared workspaces or merge on email alone', () => {
  const base: Credential = { source: 'codex', kind: 'chatgpt', ref: 'one', email, workspaceId: 'team' }
  const signed = { ...base, userId: 'member1', ref: 'two' }
  const other = { ...signed, userId: 'member2', ref: 'three' }
  const partial = { ...base, email: email.toUpperCase(), ref: 'four' }
  const incomplete = { ...base, workspaceId: undefined }
  assert.equal(groupAccounts([partial, signed]).length, 1)
  assert.equal(groupAccounts([signed, other, partial]).length, 3)
  assert.equal(groupAccounts([partial, other, signed]).length, 3)
  assert.equal(groupAccounts([incomplete, { ...incomplete, ref: 'other' }]).length, 2)
})

test('linked Codex++ profiles use the pointed settings, never stale or virtual identities', async () => {
  const { credentials } = await fixture({
    '/fixture/.codex/auth.json': login('user-local', 'acc-local'),
    '/fixture/settings.path': '/different/profile.json\n',
    '/different/profile.json': { relayProfiles: [
      { id: 'linked', relayMode: 'official', authContents: JSON.stringify(login('right', 'team')) },
      { id: 'inactive', relayMode: 'official', authContents: JSON.stringify(login('stale', 'team')) },
    ] },
    '/fixture/.codex-session-delete/gateway.json': { providers: [
      { linkedCodexRelay: 'linked', relay: { id:'provider', relayMode:'official', authContents: JSON.stringify(login('wrong', 'team')) } },
      { credentials: { settings: { official: { disabled: true } } }, relay: { id:'off', relayMode:'official', authContents: JSON.stringify(login('off', 'team')) } },
    ] },
  })
  assert.deepEqual(credentials.map(c => [c.userId, c.gatewayIds]), [['right', ['provider']]])
})

test('Codex++ pool exclusions follow full routes without masking a second source or changing rotation', async t => {
  t.mock.method(Date,'now',()=>now)
  const relay = {id:'p',relayMode:'official',authContents:JSON.stringify(login('u','team')),
    accounts:[{id:'other',authContents:JSON.stringify(login('u','personal'))}]}
  const load = async (poolExclude:string[], shared=false) => {
    const {credentials} = await fixture({
      '/fixture/.codex-session-delete/gateway.json': {providers:[{enabled:true,relay}],bindings:{codex:{poolExclude}}},
      '/fixture/.config/magpie/logins.json': shared ? [{agent:'codex',user:email,on:true,auth:login('u','team')}] : [],
    })
    const directory=new Directory(async()=>({credentials,issues:[]}))
    const {accounts,identities}=await directory.snapshot()
    assert.equal(identities.length,2)
    assert.equal(directory.candidates(accounts).length,2)
    return accounts
  }
  const initial=await load([])
  const partial=await load(['p~other'])
  assert.deepEqual(partial.filter(isVisible).map(a=>a.id),[initial[0].id])
  assert.equal(shownAccount(partial,initial[1].id)?.id,initial[0].id)
  const hidden=await load(['p'])
  assert.deepEqual(hidden.filter(isVisible),[])
  assert.equal(shownAccount(hidden,null),undefined)
  const merged=await load(['p'],true)
  assert.deepEqual(merged.filter(isVisible).map(a=>a.id),[initial[0].id])
  assert.deepEqual(merged[0].sources,['magpie'])
  assert.equal(matchesSource(merged[0],'codex-plus'),false)
})

test('disabled linked providers and credential slots cannot return through the active profile',async()=>{
  const profile={id:'linked',relayMode:'official',authContents:JSON.stringify(login('u','team'))}
  for(const provider of [
    {disabled:true,relay:profile},
    {linkedCodexRelay:'linked',relay:{id:'route',enabled:false}},
    {linkedCodexRelay:'linked',credentials:{settings:{official:{enabled:false}}}},
  ]) {
    const {credentials}=await fixture({
      '/fixture/.codex-session-delete/settings.json':{relayProfiles:[profile],relayProfilesEnabled:true,activeRelayId:'linked'},
      '/fixture/.codex-session-delete/gateway.json':{providers:[provider]},
    })
    assert.deepEqual(credentials,[])
  }
})

test('Magpie reads enabled logins and live window spans without contacting its gateway', async () => {
  const { credentials } = await fixture({
    '/xdg/magpie/logins.json': [
      { agent: 'codex', user: email, on: true, auth: login('active', 'team') },
      { agent: 'codex', user: 'paused', paused: true, auth: login('paused', 'team') },
      { agent: 'codex', user: 'gone', hidden: 'removed', auth: login('gone', 'team') },
    ],
    '/xdg/magpie/quotas.json': {
      ['codex/' + email]: {
        quota: { provider: 'codex', readAt: toDate(-1000), windows: [{ used: 40, resetsAt: toDate(1000) }, { used: 100, resetsAt: toDate(-1) }] },
        spans: [{ span: 18_000_000_000_000 }, { span: 604_800_000_000_000 }],
      },
    },
  }, { XDG_CONFIG_HOME: '/xdg' })
  assert.equal(credentials.length, 1)
  assert.equal(credentials[0].disabled, false)
  assert.equal(credentials[0].quotaAt, now - 1000)
  assert.deepEqual(credentials[0].windows, [{ minutes: 300, used: 40, resetAt: now + 1000 }])
})

test('API keys and gateway placeholders are never subscription identities', async () => {
  const key = 'synthetic-official'
  const { credentials } = await fixture({
    '/native/auth.json': { OPENAI_API_KEY: key },
    '/plus/gateway.json': { providers: [{ relay: {
      id: 'gateway-key', upstreamBaseUrl: 'http://127.0.0.1/v1', relayMode: 'pureApi',
      apiKeys: [{apiKey: key}], authContents: JSON.stringify({ OPENAI_API_KEY: key }),
    } }] },
    '/plus/settings.json': { relayProfiles: [
      { id: 'official', upstreamBaseUrl: 'https://api.openai.com/v1', apiKeys: [{ apiKey: key }] },
      { id: 'custom', upstreamBaseUrl: 'https://api.openai.com.invalid/v1', apiKey: 'synthetic-relay' },
    ] },
    '/fixture/.config/magpie/providers.json': { providers: [{ responses: 'https://api.openai.com/v1/', key }] },
  }, { CODEX_HOME: '/native', CODEX_PLUS_STATE_DIR: '/plus' })
  assert.deepEqual(credentials, [])
})

test('an active custom provider and a conflicting workspace never supply a usable grant', async () => {
  const auth = login('user', 'team')
  auth.tokens.access_token = jwt({ sub: 'user', 'https://api.openai.com/auth': { chatgpt_account_id: 'personal' } })
  const { credentials } = await fixture({
    '/fixture/.codex/auth.json': { OPENAI_API_KEY: 'synthetic-key' },
    '/fixture/.codex/config.toml': 'model_provider = "relay"',
    '/fixture/.config/magpie/logins.json': [{ agent: 'codex', on: true, user: email, auth }],
  })
  assert.deepEqual(credentials, [])
})

test('stale workspaces, disabled providers, hidden and mixed transports do not produce backup accounts', async () => {
  const old = login('old', 'other')
  old.tokens.access_token = jwt({sub:'old',exp:now/1000-1})
  const relay = { id:'p', relayMode:'official', authContents:JSON.stringify(login('u','team')) }
  const { credentials } = await fixture({
    '/fixture/.codex/auth.json': { ...login('u','team'), other_sessions: [old] },
    '/fixture/.codex-session-delete/gateway.json': {providers:[
      { relay: {...relay, authContents: JSON.stringify(old)} },
      { hidden: true, relay },
      { enabled: false, relay },
      { relay: {...relay, officialMixApiKey:true} },
      { relay: {...relay, officialAccountRef:'missing'} },
    ]},
    '/fixture/.config/magpie/logins.json': [
      {agent:'codex', user:email, auth:login('u','team')},
      {agent:'codex', user:email, auth:login('u','personal')},
      {agent:'codex', user:email, auth:login('u','other'), on:true, lapsed:'expired'},
    ],
  })
  assert.deepEqual(credentials.map(c => [c.source,c.workspaceId]), [['codex','team'],['magpie','team']])
})

test('Magpie never shares an email-keyed quota between workspaces; exact pins can identify a single owner', async () => {
  const quota = { provider:'codex', user:email, windows:[{used:42, resetsAt:toDate(10000)}] }
  const spans = [{span:18_000_000_000_000}]
  const read = async (pin?: string) => fixture({
    '/fixture/.config/magpie/logins.json': [
      {agent:'codex', id:'one', on:true, user:email, auth:login('u','personal')},
      {agent:'codex', id:'two', on:true, user:email.toUpperCase(), auth:login('u','team')},
    ],
    '/fixture/.config/magpie/quotas.json': { ['codex/'+email]:{quota:{...quota,pin},spans} },
  })
  assert.deepEqual((await read()).credentials.map(c => c.windows), [undefined,undefined])
  const { credentials } = await read('codex/two')
  assert.deepEqual(credentials.map(c => c.windows?.[0]?.used), [undefined,42])
})

test('Codex++ quota scope follows identity-token claims before access-token fallbacks', async () => {
  const auth = 'https://api.openai.com/auth'
  const { credentials } = await fixture({
    '/fixture/.codex/auth.json': { tokens: {
      id_token:jwt({sub:'primary',[auth]:{chatgpt_user_id:'uid',chatgpt_account_id:'workspace'}}),
      access_token:jwt({sub:'fallback',[auth]:{chatgpt_user_id:'other'}}),
    } },
  })
  assert.equal(credentials[0].scope,'https://auth.openai.com|primary|workspace')
  assert.equal(credentials[0].chatgptUserId,'uid')
})

test('a broken source neither hides other logins nor reports raw file contents', async () => {
  const { issues, credentials } = await fixture({
    '/fixture/.codex/auth.json': login('working', 'team'),
    '/fixture/.codex-session-delete/gateway.json': '{"secret": "sensitive"',
    '/fixture/.config/magpie/logins.json': new Error('sensitive'),
  })
  assert.equal(credentials.length, 1)
  assert.equal(issues.length, 2)
  assert.ok(!issues.join('').includes('sensitive'))
})
