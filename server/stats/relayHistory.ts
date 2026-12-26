import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Identity } from '../../shared/types.ts'
import { object, rows, str, type Json } from '../accounts/auth.ts'
import { codexPlus } from '../accounts/codex-plus.ts'
import type { readResponseIndex } from './index.ts'
import { localDay } from './rollout.ts'

type Index = Awaited<ReturnType<typeof readResponseIndex>>
type Route = { owner: string; label: string; plan: string }
type Totals = { calls:number; metered:number; input:number; output:number; cached:number }
type Request = { key:string; at:number; model:string; provider?:string; resetAt?:number; input:number; cached:number; output:number }
type Day = { calls: Request[]; invalid: boolean }
const week = 7 * 86400000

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
    routes.set(route,{owner:owner.id,label,plan})
  }
  return routes
}

function totals():Totals {
  return {calls:0,metered:0,input:0,output:0,cached:0}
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

export async function inferByRelay(identities:Identity[],actual:Index,confirmed:Map<string,string>,now:number,
  root=process.env.CODEX_PLUS_STATE_DIR || join(homedir(),'.codex-session-delete')):Promise<Map<string,string>> {
  const inferred = new Map<string,string>()
  if (!actual.size || !confirmed.size || !identities.some(i=>i.credentials.some(c=>c.source==='codex-plus'))) return inferred
  const files = await Promise.all([json(join(root,'gateway.json')),json(join(root,'gateway-usage.json'))]).catch(()=>null)
  if (!files) return inferred
  const [gateway,usage] = files
  const routes = verifiedRoutes(gateway,identities,now)
  if (!routes.size) return inferred
  const days = object(usage.days)
  const grouped = new Map<string,Map<string,Day>>()
  for (const [response,r] of actual) {
    if (!r || r.at > now || r.at <= now-4*week) continue
    const [route,model,extra] = r.model.split('/')
    const owner = routes.get(route)
    if (!owner || !model || extra!==undefined) continue
    const key = createHash('sha256').update(response).digest('hex')
    const date = localDay(r.at)
    const byDay = grouped.get(route) ?? new Map<string,Day>()
    const group = byDay.get(date) ?? {calls:[],invalid:false}
    if (confirmed.has(key) && confirmed.get(key)!==owner.owner ||
        (r.weekly?.plan && r.weekly.plan!==owner.plan)) group.invalid=true
    group.calls.push({key,at:r.at,model,provider:r.provider,resetAt:r.weekly?.resetAt,input:r.input,output:r.output,cached:r.cached})
    byDay.set(date,group)
    grouped.set(route,byDay)
  }
  for (const [route,byDay] of grouped) {
    const {owner,label}=routes.get(route)!
    for (const [date,group] of byDay) {
      if (group.invalid) continue
      const caps = ceilings(days[date],route,label)
      if (!caps?.size) continue
      const seen = new Map<string,Totals>()
      const anchors = new Map<string,Map<string,{reset:number;at:number}[]>>()
      // 分层计价会生成多条汇总。汇总只限制同日、同模型的上限，不生成或摊派额外请求。
      for (const r of group.calls) {
        const sum = seen.get(r.model) ?? totals()
        sum.calls++
        sum.input+=r.input
        sum.output+=r.output
        sum.cached+=r.cached
        seen.set(r.model,sum)
        if (r.provider && r.resetAt && r.at>=r.resetAt-week && r.at<r.resetAt && confirmed.get(r.key)===owner) {
          const providers = anchors.get(r.model) ?? new Map<string,{reset:number;at:number}[]>()
          const windows = providers.get(r.provider) ?? []
          windows.push({reset:r.resetAt,at:r.at})
          providers.set(r.provider,windows)
          anchors.set(r.model,providers)
        }
      }
      for (const [model,sum] of seen) {
        const cap = caps.get(model)
        if (!cap || sum.calls>cap.metered || sum.calls>cap.calls || sum.input>cap.input ||
            sum.output>cap.output || sum.cached>cap.cached || sum.input-sum.cached>cap.input-cap.cached) {
          anchors.delete(model)
        }
      }
      for (const r of group.calls) {
        if (!r.provider || confirmed.has(r.key)) continue
        const windows=anchors.get(r.model)?.get(r.provider)
        if (!windows?.some(({reset,at})=>Math.abs(at-r.at)<=3600000 && r.at>=reset-week && r.at<reset &&
          (!r.resetAt||Math.abs(reset-r.resetAt)<=5000))) continue
        inferred.set(r.key,owner)
      }
    }
  }
  return inferred
}
