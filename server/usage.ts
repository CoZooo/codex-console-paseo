import type { UsageReport, UsageSourceRegistration } from '@getpaseo/plugin/server'
import { z } from 'zod'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { open } from 'node:fs/promises'
import { constants } from 'node:fs'
import { rows, object } from './accounts/auth.ts'
import type { Account, Identity } from '../shared/types.ts'
import { quotaWindows } from '../shared/quota.ts'
import { message, planName } from './messages.ts'
import { isVisible, type Directory } from './routing.ts'
import type { Preferences } from './preferences.ts'

const input=z.object({id:z.string().regex(/^[a-f0-9]{64}$/)}).strict()

export function usageReport(account:Account|undefined,now=Date.now()):UsageReport {
  const windows=quotaWindows(account?.plan,account?.windows ?? [])
    .filter(w=>w.resetAt===null||w.resetAt>now)
  if (!account || !windows.length) return {status:'error',error:message('noLimits')}
  return {
    status:'available',planLabel:planName(account.plan),
    observedAt:account.updatedAt ? new Date(account.updatedAt).toISOString() : undefined,
    windows:windows.map(w=>{
      const label=w.minutes%1440===0?w.minutes/1440+'d':w.minutes%60?w.minutes+'m':w.minutes/60+'h'
      return {
        id:String(w.minutes),label,shortLabel:label,summary:true,
        usedPct:w.used,remainingPct:100-w.used,durationSeconds:w.minutes*60,
        resetsAt:w.resetAt?new Date(w.resetAt).toISOString():null,
      }
    }),
  }
}

type LastCall={model:string;id:string}

export function sessionAccount(model:string|undefined,identities:Identity[],last?:LastCall) {
  const selected=model?.trim()
  const logins=identities.flatMap(i=>i.credentials.filter(c=>c.kind==='chatgpt' && !c.disabled).map(c=>({id:i.id,c})))
  const latest=selected && last?.model===selected && logins.some(l=>l.id===last.id) ? last.id : undefined
  const unique=(ids:string[])=>new Set(ids).size===1 ? ids[0] : undefined
  if (selected?.includes('/')) {
    // 价格可按模型尾名合并，额度必须保留完整线路。相同模型可能在多个工作区同时开通。
    const [route,second]=selected.split('/')
    if (!route || !second) return
    const matches=logins.filter(({c})=>c.gatewayIds?.some(key=>key===route ||
      c.source==='codex-plus' && key.startsWith(route+'~'))).map(l=>l.id)
    if (matches.length) return unique(matches) ?? (latest && matches.includes(latest)?latest:undefined)
    if (route==='codex' || selected.startsWith('magpie/codex/')) {
      const users=logins.filter(l=>l.c.source==='magpie').map(l=>l.id)
      return unique(users) ?? (latest && users.includes(latest)?latest:undefined)
    }
    return latest
  }
  if (latest) return latest
  if (logins.some(l=>l.c.source!=='codex')) return
  return unique(logins.filter(l=>l.c.current).map(l=>l.id))
}

export async function modelWindow(model:string,root=process.env.CODEX_HOME||join(homedir(),'.codex')) {
  const file=await open(model.includes('/')?join(root,'model-catalogs','codex-plus-gateway.json'):join(root,'models_cache.json'),
    constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK).catch(()=>undefined)
  if (!file) return
  try {
    const stat=await file.stat()
    if (!stat.isFile() || stat.size>16*1024*1024) return
    const matches=rows(object(JSON.parse(await file.readFile('utf8'))).models).filter(m=>m.slug===model)
    if (matches.length!==1) return
    const {context_window:size,effective_context_window_percent:effective=100}=matches[0]
    if (typeof size==='number' && Number.isSafeInteger(size) && size>0 &&
        typeof effective==='number' && effective>0 && effective<=100) return Math.floor(size*effective/100)||undefined
  } catch { return }
  finally {await file.close()}
}

export function usageSource(directory:Directory,settings:Preferences,refresh:(id:string)=>Promise<void>):UsageSourceRegistration {
  return {
    id:'codex-console', label:'Codex Console', provider:'codex', providers:['codex'],locatorEnvKeys:['CODEX_HOME'], input,
    refresh:'automatic', cacheTtlMs:60_000,
    async discover(scope) {
      let visible:Account[]
      if (scope.kind==='session') {
        if (scope.provider!=='codex' || !scope.model || scope.env.CODEX_HOME &&
            scope.env.CODEX_HOME!==(process.env.CODEX_HOME||join(homedir(),'.codex'))) return []
        const snapshot=directory.observedSessions()
        if (!snapshot) return []
        const {accounts,identities}=snapshot
        const selected=sessionAccount(scope.model,identities)
        if (!selected) return []
        const native=identities.find(i=>i.id===selected)?.credentials.some(c=>c.source==='codex' && c.current && !c.disabled)
        if (native && !scope.env.OPENAI_BASE_URL && !scope.env.CODEX_ACCESS_TOKEN && !scope.env.CODEX_API_KEY) return []
        visible=accounts.filter(a=>a.id===selected)
      } else {
        directory.configure(await settings.read())
        visible=(await directory.snapshot()).accounts
      }
      return visible.filter(a=>a.kind==='chatgpt' && isVisible(a)).map(a=>({
        key:a.id,label:a.note || a.label,provider:'codex',harness:'Codex',input:{id:a.id},report:usageReport(a),
      }))
    },
    async fetch(value) {
      const {id}=input.parse(value)
      directory.configure(await settings.read())
      const current=(await directory.snapshot({includeHistory:false})).accounts.find(a=>a.id===id)
      if (!current || !isVisible(current)) return usageReport(undefined)
      await refresh(id)
      return usageReport((await directory.snapshot()).accounts.find(a=>a.id===id && isVisible(a)))
    },
  }
}
