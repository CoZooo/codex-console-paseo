import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Identity } from '../../shared/types.ts'
import type { Point } from '../capacity/types.ts'
import { object, rows, str, type Json } from '../accounts/auth.ts'
import { codexPlus } from '../accounts/codex-plus.ts'
import type { readResponseIndex } from './index.ts'
import { localDay } from './rollout.ts'

type Index = Awaited<ReturnType<typeof readResponseIndex>>
type Route = { owner: string; label: string; mail:string }
type Totals = { calls:number; metered:number; input:number; output:number; cached:number }
type Request = NonNullable<ReturnType<Index['get']>> & {key:string}
type Anchor = {at:number;reset:number;plan:string;used:number}
const week = 7 * 86400000
const hour = 3_600_000
const skew = 5000

async function json(path:string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > 32*1024*1024) return {}
    return object(JSON.parse(await handle.readFile('utf8')))
  } finally { await handle.close() }
}

function verifiedRoutes(gateway:Json, identities:Identity[], now:number) {
  const routes = new Map<string,Route>()
  const providers = rows(gateway.providers)
  const logins = codexPlus({},gateway,new Set())
  for (const provider of providers) {
    const relay = object(provider.relay)
    const route = str(relay.id)
    const label = str(relay.name)
    if (!route || !label || !/^[\w.-]{1,100}$/.test(route) || provider.enabled !== true ||
        provider.linkedCodexRelay || relay.relayMode !== 'official' || relay.officialMixApiKey ||
        relay.accounts != null && (!Array.isArray(relay.accounts) || relay.accounts.length)) continue
    if (providers.filter(p=>str(object(p.relay).id)===route).length !== 1) continue
    const [login] = logins.filter(c=>c.gatewayIds?.includes(route))
    if (!login || login.disabled || !login.userId || !login.workspaceId || !login.email || !login.plan ||
        login.expiresAt && login.expiresAt<=now) continue
    const mail = login.email.toLowerCase()
    const names = label.toLowerCase().split(/[\s·,，()（）<>]+/).filter(part=>part.includes('@'))
    if (names.length!==1 || names[0]!==mail) continue
    const candidates = identities.filter(i=>i.credentials.some(c=>c.source==='codex-plus' && c.gatewayIds?.includes(route)))
    if (candidates.length!==1) continue
    const [owner] = candidates
    if (identities.some(i=>i.id!==owner.id && i.credentials.some(c=>c.email?.toLowerCase()===mail))) continue
    const plan = login.plan.toLowerCase()
    const matching = owner.credentials.filter(c=>c.source==='codex-plus' && c.gatewayIds?.includes(route))
    if (matching.length!==1 || matching[0].kind!=='chatgpt' || matching[0].disabled ||
        matching[0].email?.toLowerCase()!==mail || matching[0].userId!==login.userId ||
        matching[0].workspaceId!==login.workspaceId || matching[0].plan?.toLowerCase()!==plan) continue
    routes.set(route,{owner:owner.id,label,mail})
  }
  return routes
}

function totals():Totals {
  return {calls:0,metered:0,input:0,output:0,cached:0}
}

function dailyName(entries:Json[],route:string,login:Route,confirmed:Request[]) {
  const name=str(entries.find(e=>e.providerId===route)?.provider)
  if (name===login.label) return name
  // 升降档可能只改变官方显示名中的套餐，仍须有同日同账号的实际响应佐证。
  const parts=name?.match(/^ChatGPT\s+([a-z0-9_-]+)\s*·\s*([^\s@]+@[^\s@]+)$/i)
  if (!parts || parts[2].toLowerCase()!==login.mail) return
  if (confirmed.some(r=>r.weekly?.plan===parts[1].toLowerCase())) return name
}

export function ceilings(data:unknown,route:string,label:string) {
  const models = new Map<string,Totals>()
  for (const row of rows(data)) {
    if (row.providerId!==route) continue
    if (row.provider!==label) return
    if (row.agent!=='codex') continue
    const model = str(row.model)
    const {calls,errors=0,inputTokens:input,outputTokens:output,cachedTokens:cached,tokenMeteredCalls:metered=0} = row
    if (!model || typeof calls!=='number' || typeof errors!=='number' || typeof metered!=='number' ||
        typeof input!=='number' || typeof output!=='number' || typeof cached!=='number' ||
        ![calls,errors,input,output,cached,metered].every(n=>Number.isSafeInteger(n) && n>=0) ||
        errors>calls || metered>calls || cached>input) return
    const cap = models.get(model) ?? totals()
    cap.calls += calls-errors
    cap.metered += metered
    cap.input += input
    cap.output += output
    cap.cached += cached
    models.set(model,cap)
  }
  return models
}

function compatible(r:Request, anchor:Anchor) {
  const plan=r.weekly?.plan ?? r.plan
  return (!plan || plan===anchor.plan) && r.at>=anchor.reset-week-skew && r.at<anchor.reset &&
    (!r.weekly || Math.abs(anchor.reset-r.weekly.resetAt)<=skew)
}

// 同一路由可能临时改投别的账号。先按时间查找两侧的独立证据，再核对模型和供应商。
function neighbors(calls:Request[],confirmed:Map<string,string>,owner:string,reverse:boolean) {
  const byModel=new Map<string,Anchor>()
  const result=new Map<Request,Anchor>()
  for (let i=0;i<calls.length;i++) {
    const r=calls[reverse?calls.length-1-i:i]
    const id=confirmed.get(r.key)
    if (id!==undefined && id!==owner) {
      byModel.clear()
      continue
    }
    const w=r.weekly
    const key=JSON.stringify([r.provider,r.model])
    const prev=byModel.get(key)
    if (prev && !compatible(r,prev)) byModel.delete(key)
    if (id===owner && r.provider && w?.plan && r.at>=w.resetAt-week-skew && r.at<w.resetAt) {
      byModel.set(key,{at:r.at,reset:w.resetAt,plan:w.plan,used:w.used})
    }
    const near=byModel.get(key)
    if (near && compatible(r,near) && Math.abs(r.at-near.at)<=hour) result.set(r,near)
  }
  return result
}

// 个别响应只携带套餐。需同时核实同日同模型的唯一线路、已确认的周期和请求前后的独立额度变化。
function meteredInterval(r:Request, snapshots:Point[], points:Point[], anchors:Request[], entries:Json[], route:string) {
  if (r.weekly || !r.plan || entries.some(e=>e.agent==='codex' && e.model===r.model && e.providerId!==route)) return false
  const start=snapshots.findLast(p=>p.at<=r.at)
  const end=snapshots.find(p=>p.at>=r.at)
  if (!start || !end || end.at-start.at>hour || start.used>=end.used || Math.abs(start.resetAt-end.resetAt)>skew ||
      start.plan?.trim().toLowerCase()!==r.plan || end.plan?.trim().toLowerCase()!==r.plan) return false
  if (points.some(p=>p.minutes===10080 && p.id!==start.id && Math.abs(p.resetAt-start.resetAt)<=skew)) return false
  return anchors.some(a=>a.model===r.model && a.provider===r.provider && a.weekly && a.weekly.plan===r.plan &&
    Math.abs(a.weekly.resetAt-start.resetAt)<=skew && Math.abs(a.weekly.resetAt-end.resetAt)<=skew)
}

export async function inferByRelay(identities:Identity[],actual:Index,confirmed:Map<string,string>,now:number,
  root=process.env.CODEX_PLUS_STATE_DIR || join(homedir(),'.codex-session-delete'), points:Point[]=[]):Promise<Map<string,string>> {
  const inferred = new Map<string,string>()
  if (!actual.size || !confirmed.size || !identities.some(i=>i.credentials.some(c=>c.source==='codex-plus'))) return inferred
  const files = await Promise.all([json(join(root,'gateway.json')),json(join(root,'gateway-usage.json'))]).catch(()=>null)
  if (!files) return inferred
  const [gateway,usage] = files
  const routes = verifiedRoutes(gateway,identities,now)
  if (!routes.size) return inferred
  const days = object(usage.days)
  const grouped = new Map<string,Map<string,Request[]>>()
  for (const [response,r] of actual) {
    if (!r || r.at > now || r.at <= now-4*week) continue
    const [route,model,extra] = r.model.split('/')
    const owner = routes.get(route)
    if (!owner || !model || extra!==undefined) continue
    const key = createHash('sha256').update(response).digest('hex')
    const date = localDay(r.at)
    const byDay = grouped.get(route) ?? new Map<string,Request[]>()
    const group = byDay.get(date) ?? []
    group.push({...r,key,model})
    byDay.set(date,group)
    grouped.set(route,byDay)
  }
  for (const [route,byDay] of grouped) {
    const login=routes.get(route)!
    const {owner}=login
    const snapshots=points.filter(p=>p.id===owner && p.minutes===10080 && p.at<=now && p.at<p.resetAt &&
      p.at>=p.resetAt-week-skew && p.used>=0 && p.used<=100)
      .sort((a,b)=>a.at-b.at)
    for (const [date,group] of byDay) {
      const entries=rows(days[date])
      const anchors=group.filter(r=>r.weekly?.plan && confirmed.get(r.key)===owner)
      const label=dailyName(entries,route,login,anchors)
      if (!label || !anchors.length) continue
      const caps = ceilings(entries,route,label)
      if (!caps?.size) continue
      const seen = new Map<string,Totals>()
      const plans = new Set<string>()
      let mixed=false
      // 分层计价会生成多条汇总。汇总只限制同日、同模型的上限，不生成或摊派额外请求。
      for (const r of group) {
        const sum = seen.get(r.model) ?? totals()
        sum.calls++
        sum.input+=r.input
        sum.output+=r.output
        sum.cached+=r.cached
        seen.set(r.model,sum)
        if (confirmed.has(r.key) && confirmed.get(r.key)!==owner) mixed=true
        const plan=r.weekly?.plan ?? r.plan
        if (plan) plans.add(plan)
      }
      for (const [model,sum] of seen) {
        const cap = caps.get(model)
        if (!cap || sum.calls>cap.metered || sum.calls>cap.calls || sum.input>cap.input ||
            sum.output>cap.output || sum.cached>cap.cached || sum.input-sum.cached>cap.input-cap.cached) {
          caps.delete(model)
        }
      }
      if (!caps.size) continue
      group.sort((a,b)=>a.at-b.at)
      const left=neighbors(group,confirmed,owner,false)
      const right=neighbors(group,confirmed,owner,true)
      for (const r of group) {
        if (!r.provider || !caps.has(r.model) || confirmed.has(r.key)) continue
        const a=left.get(r), b=right.get(r)
        if (mixed || plans.size>1) {
          if (!a || !b || a.at>=r.at || b.at<=r.at || a.plan!==b.plan || a.used>b.used ||
              Math.abs(a.reset-b.reset)>skew) continue
        } else if (!a && !b && !meteredInterval(r,snapshots,points,anchors,entries,route)) continue
        inferred.set(r.key,owner)
      }
    }
  }
  return inferred
}
