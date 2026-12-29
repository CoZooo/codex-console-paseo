import { resetAdvice, type ResetEvent, type ResetHint } from '../../shared/resets.ts'
import type { Account } from '../../shared/types.ts'
import type { Settings } from '../preferences.ts'
import { deadlineTime } from './feeds.ts'

const hour=3_600_000
export function resetSchedule(events:ResetEvent[],now:number,until?:number):{upcoming:ResetEvent[];hint?:ResetHint} {
  const reports=events.filter(e=>e.kind==='regular' && e.confirmed && e.at<=now).sort((a,b)=>a.at-b.at)
  const confirmed=reports.at(-1)
  const latest=confirmed && now-confirmed.at<24*hour?confirmed:undefined
  const rounds=new Map<number,ResetEvent>()
  for (const event of events) {
    if (event.kind!=='scheduled' || event.at>now || !event.target || event.target<=event.at) continue
    const target=deadlineTime(event.target)
    const old=rounds.get(target)
    const preferred=old && old.at>event.at ? old : event
    rounds.set(target,{...preferred,target,
      sources:[...new Set([...(old?.sources??[]),...event.sources])],
      confirmedThrough:event.confirmedThrough??old?.confirmedThrough})
  }
  // 同时预告的多轮，单次确认只结束其中一轮，不能把后面的预告一并清空。
  const pending=[...rounds.values()].sort((a,b)=>a.target!-b.target!)
  for (const report of reports) {
    const i=pending.findIndex(e=>Math.max(e.at,e.confirmedThrough??0)<report.at)
    if (i>=0) pending.splice(i,1)
  }
  const upcoming=pending.filter(e=>e.target!>now)
  const planned=upcoming[0]
  if (!latest && !planned) return {upcoming}
  const expires=until??planned?.target??(latest!.at+24*hour)
  if (expires<=now) return {upcoming:[]}
  return {upcoming,hint:{target:planned?.target,announced:planned?.at,latest:latest?.at,expires,
    sources:[...new Set([...(planned?.sources??[]),...(latest?.sources??[])])]}}
}

export function currentHint(events:ResetEvent[],now:number,until?:number):ResetHint|undefined {
  return resetSchedule(events,now,until).hint
}

type Alert = {
  key:string
  title:'resetReported'|'resetScheduled'|'resetBanked'|'resetSoon'
  body:'resetCheck'|'resetWhen'|'resetBankedCheck'|'resetUnused'
  value?:string
}

export function alertsFor(events:ResetEvent[],prefs:Pick<Settings,'resetAlerts'|'resetSince'|'resetSent'>,accounts:Account[],now:number) {
  const alerts:Alert[]=[]
  if (!prefs.resetAlerts) return alerts
  const hint=currentHint(events,now,now+hour)
  const recent=(e:ResetEvent)=>e.at>prefs.resetSince && e.at<=now && now-e.at<6*hour
  const add=(alert:Alert)=>{if (!prefs.resetSent.includes(alert.key)) alerts.push(alert)}
  // 两站可能引用同一轮重置的不同帖子，先后到达的报告只提醒一次。
  const reported=(event:ResetEvent,title:Alert['title'],body:Alert['body'])=>{
    const prefix=event.kind+'/'
    if (prefs.resetSent.some(key=>{
      if (!key.startsWith(prefix)) return false
      const [,at,id]=key.split('/')
      return id===event.id || Math.abs(event.at-Number(at))<15*60_000
    })) return
    add({key:prefix+event.at+'/'+event.id,title,body})
  }
  const at=hint?.target
  if (at) {
    const time=new Date(at).toLocaleString(undefined,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})
    const count=accounts.filter(a=>resetAdvice(a,hint,now)==='remaining').length
    if (at-now<=hour && count) {
      add({key:'remaining-'+at,title:'resetSoon',body:'resetUnused',value:String(count)})
    } else if (hint.announced!>prefs.resetSince && !prefs.resetSent.includes('remaining-'+at)) {
      add({key:'schedule-'+at,title:'resetScheduled',body:'resetWhen',value:time})
    }
  }
  for (const event of events) {
    if (!event.confirmed || !recent(event)) continue
    if (event.kind==='regular') reported(event,'resetReported','resetCheck')
    if (event.kind==='banked') reported(event,'resetBanked','resetBankedCheck')
  }
  return alerts
}
