import type { UsageReport, UsageSourceRegistration } from '@getpaseo/plugin/server'
import { z } from 'zod'
import type { Account, Identity } from '../shared/types.ts'
import { quotaWindows } from '../shared/quota.ts'
import { message, planName } from './messages.ts'
import type { Directory } from './routing.ts'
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

export function sessionAccount(model:string|undefined,identities:Identity[],displayId:string|null) {
  // 宿主没有提供会话 ID。指定展示的账号只控制可见性，不参与请求路由或用量归属。
  if (displayId) return displayId
  const route=model?.includes('/') ? model.split('/')[0] : undefined
  const matches=identities.filter(i=>i.credentials.some(c=>c.kind==='chatgpt' && !c.disabled &&
    (route ? c.gatewayIds?.includes(route) : true)))
  return matches.length===1 ? matches[0].id : undefined
}

export function usageSource(directory:Directory,settings:Preferences,refresh:(id:string)=>Promise<void>):UsageSourceRegistration {
  return {
    id:'codex-console', label:'Codex Console', provider:'codex', providers:['codex'], input,
    refresh:'automatic', cacheTtlMs:60_000,
    async discover(scope) {
      if (scope.kind==='session' && scope.provider!=='codex') return []
      const prefs=await settings.read()
      directory.configure(prefs)
      const {accounts,identities}=await directory.snapshot()
      const selected=scope.kind==='session' ? sessionAccount(scope.model,identities,prefs.displayId) : undefined
      return accounts.filter(a=>a.kind==='chatgpt' && (scope.kind==='global'||a.id===selected)).map(a=>({
        key:a.id,label:a.note || a.label,provider:'codex',harness:'Codex',input:{id:a.id},report:usageReport(a),
      }))
    },
    async fetch(value) {
      const {id}=input.parse(value)
      await refresh(id)
      return usageReport((await directory.snapshot()).accounts.find(a=>a.id===id))
    },
  }
}
