import { createHash } from 'node:crypto'
import type { Identity } from '../../shared/types.ts'
import type { readResponseIndex } from '../stats/index.ts'
import { inferByWindow, responseObservations } from '../stats/observations.ts'
import { inferByRelay } from '../stats/relayHistory.ts'
import { plusArchive } from '../stats/plusArchive.ts'
import { magpieArchive } from './magpie.ts'
import { localDay } from '../stats/rollout.ts'
import { deduplicate } from './estimate.ts'
import type { Evidence, Point, Usage } from './types.ts'

type NativeIndex=Awaited<ReturnType<typeof readResponseIndex>>
const digest=(id:string)=>createHash('sha256').update(id).digest('hex')
const week=7*86400000

export function confirmSameRoute(actual:NativeIndex,days:Map<string,string>,known:Map<string,string>) {
  type Group={id:string;reset?:number;plan?:string;candidate:{key:string;at:number}[];conflict:boolean;from:number;to:number}
  const groups=new Map<string,Group>()
  for(const [response,r] of actual) {
    if(!r?.provider)continue
    const date=localDay(r.at)
    const id=days.get(JSON.stringify([date,r.model]))
    if(!id)continue
    const k=JSON.stringify([date,r.model,r.threadId,r.provider])
    const entry:Group=groups.get(k)??{id,candidate:[],conflict:false,from:Infinity,to:-Infinity}
    const key=digest(response)
    if(known.has(key)&&known.get(key)!==id)entry.conflict=true
    if(r.weekly) {
      const {resetAt,plan}=r.weekly
      if(!plan || entry.plan && entry.plan!==plan ||
          entry.reset && Math.abs(entry.reset-resetAt)>5000 ||
          r.at<resetAt-week-5000 || r.at>=resetAt) entry.conflict=true
      entry.reset??=resetAt
      entry.plan??=plan
      if(known.get(key)===id){
        entry.from=Math.min(entry.from,r.at)
        entry.to=Math.max(entry.to,r.at)
      }
    }
    if(!known.has(key))entry.candidate.push({key,at:r.at})
    groups.set(k,entry)
  }
  for(const group of groups.values()) {
    if(group.conflict||group.from>=group.to)continue
    // 同日汇总无法证明会话开始或结束时用的账号，只补前后都已核实的区间。
    for(const {key,at} of group.candidate)if(at>group.from&&at<group.to)known.set(key,group.id)
  }
}

export function corroborateHistory(actual:NativeIndex,known:Map<string,string>,points:Point[],archived:Point[],now:number) {
  const anchors=points.filter(p=>p.minutes===10080&&p.resetAt<now&&p.at<p.resetAt)
  if(!anchors.length||!archived.length)return
  for(const [response,r] of actual) {
    const w=r?.weekly
    if(!r||!w?.plan||w.resetAt>now||r.at<w.resetAt-week-5000)continue
    const key=digest(response)
    if(known.has(key)) continue
    // 已结束的周期可通过两套独立历史交叉验证，不能把另一账号相同的套餐当作依据。
    const cycle=anchors.filter(p=>Math.abs(p.resetAt-w.resetAt)<=5000)
    const id=cycle[0]?.id
    if(!id || cycle.some(p=>p.id!==id || p.plan && p.plan.toLowerCase()!==w.plan))continue
    const independent=archived.filter(p=>Math.abs(p.resetAt-w.resetAt)<=5000)
    if(!independent.length||independent.some(p=>p.id!==id||p.plan&&p.plan.toLowerCase()!==w.plan)) continue
    if(!cycle.some(p=>p.plan?.toLowerCase()===w.plan&&Math.abs(p.at-w.at)<=300000&&Math.abs(p.used-w.used)<=1))continue
    known.set(key,id)
  }
}

export async function reconcile(local:Evidence,actual:NativeIndex,now:number,identities:Identity[],owners:Map<string,string>) {
  const known=new Map(owners)
  for (const r of local.requests) if (!known.has(r.requestId)) known.set(r.requestId,r.id)
  const old={points:[] as Point[],days:new Map<string,string>()}
  const [magpie,plus]=await Promise.all([
    magpieArchive(identities,actual,now).catch(()=>({verified:new Map<string,string>(),points:[]})),
    plusArchive(identities,actual,now,undefined,old).catch(()=>new Map<string,string>()),
  ])
  for(const [key,id] of magpie.verified) {
    if (!known.has(key)) known.set(key,plus.has(key)&&plus.get(key)!==id?'':id)
  }
  for(const [key,id] of plus) if(!known.has(key))known.set(key,id)

  const plans=new Map(identities.map(i=>[i.id,i.credentials.find(c=>c.plan)?.plan]))
  for(const p of old.points) p.plan??=plans.get(p.id)
  // 同一快照优先保留当时入库的套餐，避免被归档登录的当前套餐覆盖。
  const base=deduplicate([local,{points:[...old.points,...magpie.points],requests:[]}])
  for (const [id,owner] of inferByWindow(base,actual,now,identities)) {
    if (!known.has(id)) known.set(id,owner)
  }
  corroborateHistory(actual,known,magpie.points,old.points,now)
  const extra=await inferByRelay(identities,actual,known,now,undefined,local.points).catch(()=>new Map<string,string>())
  confirmSameRoute(actual,old.days,known)
  for(const [id,owner] of extra) if(!known.has(id))known.set(id,owner)
  const indexed=new Set(local.requests.map(r=>r.requestId))
  const plansByRequest=new Map<string,string>()
  const recovered:Usage[]=[]
  for (const [responseId,usage] of actual) {
    if(!usage) continue
    const requestId=digest(responseId)
    const id=known.get(requestId)
    if (!id) continue
    const plan=usage.weekly?.plan ?? usage.plan
    if (indexed.has(requestId)) {
      if (plan) plansByRequest.set(requestId,plan)
      continue
    }
    recovered.push({requestId,id,at:usage.at,model:usage.model,input:usage.input,cached:usage.cached,output:usage.output,plan})
  }
  const tagged=local.requests.map(r=>plansByRequest.has(r.requestId)?{...r,plan:plansByRequest.get(r.requestId)}:r)
  // 归档登录的套餐只帮助识别旧请求，不是当时的容量观测。
  const combined={points:local.points,requests:[...tagged,...recovered.filter(r=>r.at>=now-4*week)]}
  // 从会话补的观测仅用于当次估算。下次核对身份时仍须依靠独立的账号快照。
  const readings=responseObservations(combined,actual,now)
  return {recovered,evidence:deduplicate([combined,{points:readings,requests:[]}])}
}
