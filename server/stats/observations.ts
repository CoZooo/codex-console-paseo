import { createHash } from 'node:crypto'
import type { Identity } from '../../shared/types.ts'
import type { Evidence, Point } from '../capacity/types.ts'
import type { readResponseIndex } from './index.ts'
import type { WeeklyReading } from './rollout.ts'

type Index = Awaited<ReturnType<typeof readResponseIndex>>
const week = 7 * 86400000
const hour = 3600000
const skew = 5000

function digest(id:string) {
  return createHash('sha256').update(id).digest('hex')
}

function independent(points: Point[], now: number) {
  const cycles = new Map<number, Point[]>()
  for (const p of points) {
    if (p.minutes !== 10080 || p.at > now || p.resetAt <= p.at || p.resetAt-p.at > week+skew ||
        !(p.used >= 0 && p.used <= 100) || !p.id) continue
    const key = Math.floor(p.resetAt/skew)
    const cycle = cycles.get(key) ?? []
    cycle.push(p)
    cycles.set(key, cycle)
  }
  for (const values of cycles.values()) values.sort((a,b) => a.at-b.at)
  return (target: WeeklyReading) => {
    const key = Math.floor(target.resetAt/skew)
    let id:string | undefined
    let before:Point | undefined
    let after:Point | undefined
    const observed = new Map<number,Point>()
    for (const slot of [key-1,key,key+1]) {
      for (const p of cycles.get(slot) ?? []) {
        if (Math.abs(p.resetAt - target.resetAt) > skew) continue
        // 同一周期若有多个账号，即使用量或套餐看起来更接近其中一个，也不作归属。
        if (id && p.id !== id) return
        id = p.id
        const prior = observed.get(p.at)
        if (prior && (prior.used !== p.used || prior.plan?.trim().toLowerCase() !== p.plan?.trim().toLowerCase())) return
        observed.set(p.at,p)
        if (p.at <= target.at && (!before || before.at < p.at)) before = p
        if (p.at >= target.at && (!after || after.at > p.at)) after = p
      }
    }
    if (id) return { id, before, after }
  }
}

export function inferByWindow(evidence:Evidence,actual:Index,now:number,identities:Identity[]) {
  const anchors = independent(evidence.points,now)
  const reliable = new Set<string>()
  for (const {id,credentials} of identities) {
    const owners = new Set<string>()
    for (const c of credentials) {
      if (c.kind !== 'chatgpt' || c.disabled || !c.userId || !c.workspaceId) continue
      owners.add(JSON.stringify([c.userId,c.workspaceId]))
    }
    if (owners.size === 1) reliable.add(id)
  }
  const assigned = new Set(evidence.requests.map(r=>r.requestId))
  const mapping = new Map<string,string>()
  for (const [response,record] of actual) {
    const w = record?.weekly
    if (!w?.plan || !record || w.at>now || record.at<=now-4*week || w.used<=0 || w.used>=100) continue
    const key = digest(response)
    if (assigned.has(key)) continue
    const match = anchors(w)
    if (!match) continue
    const {id,before,after} = match
    // 套餐会升降，归属取决于当时的两次观测，不能拿今天的套餐否决历史用量。
    if (!reliable.has(id) || !before || !after) continue
    if (before.plan?.trim().toLowerCase() !== w.plan || after.plan?.trim().toLowerCase() !== w.plan) continue
    if (after.at-before.at>hour || before.at > record.at || before.used>=after.used ||
        Math.abs(after.resetAt-before.resetAt)>skew) continue
    if (before.used<=w.used && w.used<=after.used) mapping.set(key,id)
  }
  return mapping
}

export function responseObservations(evidence:Evidence,actual:Index,now=Date.now()):Point[] {
  const anchors = independent(evidence.points,now)
  const source = new Map(evidence.requests.filter(r=>!r.imported).map(r=>[r.requestId,r]))
  const points = new Map<string,Point|null>()
  for (const [response,record] of actual) {
    if (!record?.weekly || record.weekly.at>now) continue
    const row=source.get(digest(response))
    if (!row || row.input!==record.input || row.output!==record.output || row.cached!==record.cached ||
        Math.abs(row.at-record.at)>10000) continue
    const w=record.weekly
    const match=anchors(w)
    if (!match || match.id!==row.id) continue
    const {before,after}=match
    if (before?.at===w.at || after?.at===w.at) continue
    const compatible=(p:Point)=>!w.plan || !p.plan || p.plan.trim().toLowerCase()===w.plan
    if (before && !compatible(before) || after && !compatible(after)) continue
    const bracketed=before && after && after.at-before.at<=hour &&
      before.used<=w.used && w.used<=after.used
    const near=(!before || !after || after.at-before.at>hour) &&
      [before,after].some(p=>p && Math.abs(p.at-w.at)<=120000 && Math.abs(p.used-w.used)<=1)
    if (!bracketed && !near) continue
    const key=row.id+':'+w.at
    const prior=points.get(key)
    if (prior===null || prior && (prior.used!==w.used || prior.resetAt!==w.resetAt)) points.set(key,null)
    else points.set(key,{...w,id:row.id,minutes:10080})
  }
  return [...points.values()].filter((p):p is Point=>!!p).sort((a,b)=>a.at-b.at)
}
