import { createHash } from 'node:crypto'
import { discover, groupAccounts } from './accounts/index.ts'
import { lookup, type Reading } from './quota.ts'
import type { Account, Credential, Identity, QuotaWindow, Dashboard } from '../shared/types.ts'
import { quotaWindows } from '../shared/quota.ts'
import type { Settings } from './preferences.ts'
import type { History } from './capacity/index.ts'

function grantKey(c: Credential) {
  return createHash('sha256').update(c.accessToken ?? '').digest('hex')
}

function live(w: QuotaWindow) {
  return !w.resetAt || w.resetAt > Date.now()
}

export function isVisible(account:Account) {
  return account.visibility ? account.visibility === 'show' : !account.defaultHidden
}

export function hiddenAccountIds(accounts:Account[],prefs:Settings) {
  // 暂时不在来源目录中的账号也可能在历史账单里。
  const ids = new Set(Object.keys(prefs.visibility).filter(id=>prefs.visibility[id]==='hide'))
  for (const account of accounts) if (!isVisible(account)) ids.add(account.id)
  return ids
}

export function sidebarPin(accounts:Account[], displayId:string|null) {
  return displayId && accounts.some(a=>a.id===displayId && !isVisible(a)) ? null : displayId
}

export function shownAccount(accounts:Account[], displayId:string|null) {
  const subscriptions = accounts.filter(a => a.kind === 'chatgpt' && isVisible(a))
  const pin = sidebarPin(accounts,displayId)
  if (pin) return subscriptions.find(a => a.id === pin)
  const usable = subscriptions.filter(a => a.status === 'ready' || a.status === 'limited')
  return usable.find(a => a.sources.includes('codex') && a.windows.length)
    ?? usable.find(a => a.windows.length) ?? usable[0] ?? subscriptions[0]
}

export function rank(accounts: Account[], preferred?: string, strategy:Dashboard['strategy']='balance', threshold=0) {
  const floor = (a: Account) => {
    const windows = quotaWindows(a.plan,a.windows).filter(live)
    return windows.length ? Math.min(...windows.map(w => 100 - w.used)) : -1
  }
  const reset = (a:Account) => Math.min(...quotaWindows(a.plan,a.windows).filter(live).map(w=>w.resetAt ?? Infinity))
  const priority = (a:Account,b:Account) => (a.priority ?? Infinity)-(b.priority ?? Infinity)
  const sorted = accounts.filter(a => a.kind === 'chatgpt' && a.status === 'ready' && !a.excluded && floor(a)!==0)
    .sort((a,b) => (strategy === 'priority' ? priority(a,b) : strategy === 'reset' ? reset(a)-reset(b) : 0)
      || floor(b) - floor(a) || priority(a,b) || a.id.localeCompare(b.id))
  const current = sorted.find(a=>a.id===preferred) ?? sorted[0]
  if (!current) return []
  const remaining = floor(current)
  const better = threshold>0 && remaining>=0 && remaining<=threshold
    ? sorted.find(a=>floor(a)>=remaining+5) : undefined
  const first = better ?? current
  return [first, ...sorted.filter(a=>a!==first)]
}

export class Directory {
  excluded = new Set<string>()
  prefs?:Settings
  history?:History
  private observed?:{accounts:Account[];identities:Identity[];at:number}

  // 宿主查询单个会话时只看已识别的线路，不在圆环展开时重新扫描登录目录。
  observedSessions() {
    const value=this.observed
    if (value && Date.now()-value.at<120_000) return value
  }
  configure(prefs:Settings) {
    this.prefs = prefs
    this.excluded = new Set(prefs.excluded)
    for (const [id,data] of Object.entries(prefs.readings)) {
      if (!this.readings.has(id)) this.readings.set(id,data)
    }
  }
  private incompatible = new Map<string,number>()

  unsupported(id:string,model:string) {
    if (model) this.incompatible.set(id+':'+model,Date.now()+15*60_000)
  }

  candidates(accounts:Account[],preferred?:string,midTurn=false,model?:string) {
    for (const [key,until] of this.incompatible) if (until<=Date.now()) this.incompatible.delete(key)
    const eligible = accounts.filter(a=>!model||!this.incompatible.has(a.id+':'+model))
    return rank(eligible,preferred,this.prefs?.strategy,midTurn ? 0 : this.prefs?.threshold)
  }
  readings = new Map<string, Reading>()
  rejected = new Set<string>()
  private pending = new Map<string, Promise<void>>()
  private load: typeof discover
  private readQuota: typeof lookup

  constructor(load = discover, readQuota = lookup) {
    this.load = load
    this.readQuota = readQuota
  }

  grants(identity: Identity) {
    const unique = new Map<string, Credential>()
    for (const c of identity.credentials) {
      if (!c.accessToken || c.disabled || (c.expiresAt && c.expiresAt <= Date.now())) continue
      if (c.kind === 'api-key' && c.baseUrl !== 'https://api.openai.com/v1') continue
      const key = grantKey(c)
      if (!this.rejected.has(key)) unique.set(key, c)
    }
    return [...unique.values()].sort((a,b) => (b.expiresAt ?? 0) - (a.expiresAt ?? 0))
  }

  describe(identity: Identity): Account {
    const { id, credentials } = identity
    const inPool = credentials.filter(c=>!c.poolExcluded)
    const sources = [...new Set((inPool.length ? inPool : credentials).map(c=>c.source))]
    const candidate = this.grants(identity)[0]
    const first = candidate ?? credentials[0]
    const info = this.readings.get(id)
    const email = credentials.find(c => c.email)?.email
    const cache = credentials.filter(c => c.windows?.length).sort((a,b)=>(b.quotaAt ?? 0)-(a.quotaAt ?? 0))[0]
    const newer = !!info?.windows.length && (info.updatedAt ?? 0) >= (cache?.quotaAt ?? 0)
    const plan = (newer ? info.plan : cache?.plan) ?? info?.plan ?? first.plan ?? credentials.find(c=>c.plan)?.plan
    const direct = quotaWindows(plan,info?.windows ?? []).filter(live)
    const cached = quotaWindows(plan,cache?.windows ?? []).filter(live)
    const fresh = direct.length>0 && (newer || !cached.length)
    const windows = fresh ? direct : cached
    const limited = (info?.blockedUntil ?? 0) > Date.now() || windows.some(w => w.used >= 100)
    const status = credentials.every(c => c.disabled) ? 'disabled'
      : !candidate ? (credentials.some(c => c.accessToken) ? 'expired' : 'unavailable')
      : limited ? 'limited' : 'ready'
    const workspace = credentials.find(c => c.kind === 'chatgpt' && c.label && c.label !== email)?.label
    return {
      id, email, excluded: this.excluded.has(id), kind: first.kind, plan,
      label: email ?? first.label ?? ('Codex · ' + id.slice(0,6)),
      workspace: first.kind === 'chatgpt' ? workspace ?? first.workspaceId?.slice(-8) : undefined,
      sources, defaultHidden: !inPool.length, visibility:this.prefs?.visibility?.[id],
      windows, status, updatedAt: fresh ? info?.updatedAt : cached.length ? cache?.quotaAt : undefined,
      note:this.prefs?.notes[id],
      cooldownUntil:info?.blockedUntil && info.blockedUntil>Date.now() ? info.blockedUntil : undefined,
      sourceStatus:sources.map(source=>{
        const scoped = credentials.filter(c => c.source === source)
        const granted = this.grants({id,credentials:scoped}).length > 0
        return {source,status:granted ? status : scoped.every(c=>c.disabled) ? 'disabled' : 'expired'}
      }),
      error: status === 'unavailable' && first.kind === 'api-key'
        ? 'key' : info?.error,
    }
  }

  async snapshot({includeTrend = false,includeHistory = true} = {}) {
    const at=Date.now()
    const { credentials, issues } = await this.load()
    const identities = groupAccounts(credentials)
    const accounts = identities.map(i => this.describe(i))
    const order = new Map(this.prefs?.order.map((id,i)=>[id,i]))
    accounts.sort((a,b)=>(order.get(a.id) ?? Infinity)-(order.get(b.id) ?? Infinity))
    accounts.forEach((account,index)=>account.priority=index+1)
    if (includeHistory && this.history && accounts.length) await this.history.apply(accounts,identities,this.prefs?.prices ?? {},this.prefs?.calibrations,includeTrend)
    if (includeHistory && (!this.observed || this.observed.at<=at)) {
      this.observed={at,accounts:accounts.map(({weekly,...account})=>account),identities:identities.map(({id,credentials})=>({
        id, credentials:credentials.map(({source,ref,kind,current,gatewayIds,disabled})=>({source,ref,kind,current,gatewayIds,disabled})),
      }))}
    }
    return {identities, accounts, issues}
  }

  clearCooldown(id:string) {
    const reading = this.readings.get(id)
    if (reading) delete reading.blockedUntil
    for (const key of this.incompatible.keys()) if (key.startsWith(id+':')) this.incompatible.delete(key)
  }

  reject(c: Credential) {
    this.rejected.add(grantKey(c))
  }

  limit(id: string, seconds: number) {
    this.readings.set(id, {
      windows: [], ...this.readings.get(id),
      blockedUntil: Date.now() + Math.max(1, Math.min(604800, seconds)) * 1000,
    })
  }

  async refresh(id?: string) {
    const {identities,accounts} = await this.snapshot()
    const visible = new Set(accounts.filter(isVisible).map(a=>a.id))
    const queue = identities.filter(i => (id ? id === i.id : visible.has(i.id)) && i.credentials[0].kind === 'chatgpt')
    const worker = async () => {
      let item
      while ((item = queue.shift())) await this.refreshOne(item)
    }
    await Promise.all(Array.from({length: Math.min(4, queue.length)}, worker))
  }

  private async refreshOne(item: Identity) {
    const {id} = item
    if (this.pending.has(id)) return this.pending.get(id)
    const refresh = async () => {
      let error = 'signIn'
      const grants = this.grants(item)
      if (!grants.length) return
      for (const login of grants) {
        try {
          const data = await this.readQuota(login)
          if (typeof data !== 'number') {
            this.readings.set(id, data)
            this.history?.observe({requests:[],points:data.windows.flatMap(w=>w.resetAt ? [{
              id, at:data.updatedAt ?? Date.now(), resetAt:w.resetAt, used:w.used, minutes:w.minutes, plan:data.plan,
            }] : [])})
            return
          }
          if (data === 401) {
            this.reject(login)
            continue
          }
          error = data === 429 ? 'rate' : 'access'
        } catch {
          error = 'refresh'
        }
        break
      }
      this.readings.set(id, {windows: this.describe(item).windows, ...this.readings.get(id), error})
    }
    const promise = refresh().finally(() => this.pending.delete(id))
    this.pending.set(id, promise)
    return promise
  }
}
