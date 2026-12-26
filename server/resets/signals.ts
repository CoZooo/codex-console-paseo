import { resetAdvice, type ResetEvent, type ResetHint } from '../../shared/resets.ts'
import type { Account } from '../../shared/types.ts'
import type { Settings } from '../preferences.ts'

const hour=3_600_000
export function currentHint(events:ResetEvent[],now:number,until?:number):ResetHint|undefined {
  const confirmed=events.find(e=>e.kind==='regular' && e.confirmed && e.at<=now)
  const latest=confirmed && now-confirmed.at<24*hour?confirmed:undefined
  const planned=events.find(e=>e.kind==='scheduled' && e.at<=now && e.target && e.target>now && e.at>=(confirmed?.at??0))
  if (!latest && !planned) return
  const expires=until??planned?.target??(latest!.at+24*hour)
  if (expires<=now) return
  return {target:planned?.target,announced:planned?.at,latest:latest?.at,expires,
    sources:[...new Set([...(planned?.sources??[]),...(latest?.sources??[])])]}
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
  const latest=events.find(e=>e.kind==='regular' && e.confirmed && recent(e))
  if (latest) reported(latest,'resetReported','resetCheck')
  const banked=events.find(e=>e.kind==='banked' && e.confirmed && recent(e))
  if (banked) reported(banked,'resetBanked','resetBankedCheck')
  return alerts
}
