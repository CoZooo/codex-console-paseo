import type { PluginServerContext } from '@getpaseo/plugin/server'
import { resetPart, resetPollInterval, resetsRpc, sites, type FeedKey, type ResetEvent, type ResetHint, type ResetSnapshot } from '../../shared/resets.ts'
import type { Account } from '../../shared/types.ts'
import type { Preferences } from '../preferences.ts'
import { message } from '../messages.ts'
import { resetEndpoints, resetFeed, systemProxy } from '../proxy.ts'
import { parseFeed, mergeEvents } from './feeds.ts'
import { alertsFor, currentHint, resetSchedule } from './signals.ts'
import { ResetCache } from './cache.ts'

const minute = 60_000
const keys = Object.keys(resetEndpoints) as FeedKey[]
const core:FeedKey[] = ['status','resets','forecast','timeline']

export class ResetTracker {
  private cache:ResetCache
  private pending = new Map<FeedKey,Promise<void>>()
  private attempts = new Map<FeedKey,number>()
  private controller = new AbortController()
  private notifying?:Promise<void>
  private timer?:ReturnType<typeof setTimeout>
  private registered=false
  private resumeAt?:number
  private nextPoll=0
  private settings:Preferences
  private server:PluginServerContext
  private accounts:()=>Promise<Account[]>
  private proxy:typeof systemProxy
  private load:typeof resetFeed
  constructor(server:PluginServerContext,settings:Preferences,accounts:()=>Promise<Account[]>,proxy=systemProxy,load=resetFeed) {
    this.settings=settings
    this.cache=new ResetCache(settings.root)
    this.server=server
    this.accounts=accounts
    this.proxy=proxy
    this.load=load
  }

  private async read(key:FeedKey, proxy:NonNullable<Awaited<ReturnType<typeof systemProxy>>>,force:boolean,now:number) {
    if (this.pending.has(key)) return this.pending.get(key)
    const last=this.cache.entries.get(key)
    const previous=this.attempts.get(key)
    if (!force && previous!==undefined && now-previous<resetPollInterval) return
    this.attempts.set(key,now)
    const job=(async()=>{
      try {
        const signal=AbortSignal.any([this.controller.signal,AbortSignal.timeout(12_000)])
        const data=resetPart.parse(parseFeed(key,await this.load(key,proxy,signal)))
        signal.throwIfAborted()
        if (data.stale && last && !last.data.stale) {
          last.failed=true
          return
        }
        this.cache.set(key,{data,at:Date.now()})
      } catch {
        if (last) last.failed=true
      }
    })()
    this.pending.set(key,job)
    try { await job } finally { this.pending.delete(key) }
  }

  private parts(list:FeedKey[],live=false) {
    const now=Date.now()
    return list.flatMap(key=>{
      const part=this.cache.entries.get(key)
      if (!part) return []
      if (live && (part.restored || part.failed || part.data.stale || now-part.at>resetPollInterval)) return []
      return [part]
    })
  }

  private scheduleView(now:number) {
    const trusted=this.parts(core).filter(p=>!p.data.stale)
    return resetSchedule(mergeEvents(trusted.flatMap(p=>p.data.events)),now)
  }

  async hint():Promise<ResetHint|undefined> {
    await this.cache.ready
    return this.scheduleView(Date.now()).hint
  }

  private async notify(events:ResetEvent[],localOnly:boolean) {
    const prefs=await this.settings.read()
    if (!prefs.resetAlerts || this.controller.signal.aborted) return
    const now=Date.now()
    const planned=currentHint(events,now)?.target
    if (localOnly && (!planned || planned-now>60*minute || prefs.resetSent.includes('remaining-'+planned))) return
    const accounts=planned && planned-now<=60*minute ? await this.accounts() : []
    for (const alert of alertsFor(events,prefs,accounts,now)) {
      if (localOnly && alert.title!=='resetSoon') continue
      const current=await this.settings.read()
      if (this.controller.signal.aborted || !current.resetAlerts || current.resetSince!==prefs.resetSince) break
      if (current.resetSent.includes(alert.key)) continue
      const result=await this.server.notifications.send({
        key:alert.key,title:message(alert.title),body:message(alert.body,alert.value),
        open:{type:'screen',screenId:'console',params:{tab:'resets'}},
      })
      if (result.status!=='sent' && result.status!=='deduplicated') break
      await this.settings.update(p=>({resetSent:[...p.resetSent,alert.key].slice(-80)}))
    }
  }

  async update({refresh=false,alerts}: {refresh?:boolean;alerts?:boolean}={},background=false):Promise<ResetSnapshot> {
    await this.cache.ready
    if (alerts!==undefined) await this.settings.update(p=>alerts===p.resetAlerts?{}:{
      resetAlerts:alerts,resetSince:Date.now(),
    })
    const proxy=await this.proxy()
    const now=Date.now()
    const target=this.scheduleView(now).hint?.target
    const due=this.resumeAt!==undefined && this.resumeAt<=now
    const paused=!refresh && !due && !!target && target>now
    if (!paused && !this.controller.signal.aborted) {
      if (due) this.resumeAt=undefined
      if (due || refresh || now>=this.nextPoll) this.nextPoll=now+resetPollInterval
      if (proxy) await Promise.all((background?core:keys).map(key=>this.read(key,proxy,refresh||due,now)))
      this.cache.reconcile()
      await this.cache.save()
    }
    const prefs=await this.settings.read()
    if ((proxy || paused) && prefs.resetAlerts && !this.controller.signal.aborted) {
      if (!this.notifying) {
        const active=mergeEvents(this.parts(core,!paused).flatMap(p=>p.data.stale?[]:p.data.events))
        this.notifying=this.notify(active,paused).finally(()=>{this.notifying=undefined})
      }
      await this.notifying?.catch(()=>{})
    }
    const {hint,upcoming}=this.scheduleView(Date.now())
    this.schedule(hint?.target,prefs.resetAlerts)
    const parts=this.parts(keys)
    const sources=sites.map(site=>{
      const wanted=keys.filter(key=>resetEndpoints[key][0]===site)
      const present=this.parts(wanted)
      const fresh=present.filter(p=>(paused||!p.restored)&&!p.failed&&!p.data.stale)
      const expected=paused?wanted.filter(key=>core.includes(key)||this.cache.entries.has(key)):wanted
      return {site,at:present.length?Math.max(...present.map(p=>p.at)):undefined,
        status:!proxy||!fresh.length?'offline' as const:fresh.length<expected.length?'partial' as const:'ok' as const}
    })
    return {
      alerts:prefs.resetAlerts,proxy:!!proxy,sources,hint,upcoming,
      events:mergeEvents(parts.flatMap(p=>p.data.events)),
      checkedAt:parts.length?Math.max(...parts.map(p=>p.at)):undefined,
      forecast:parts.find(p=>p.data.forecast)?.data.forecast,
      service:parts.find(p=>p.data.service)?.data.service,
      summary:parts.find(p=>p.data.summary)?.data.summary,
    }
  }

  private schedule(target:number|undefined,alerts:boolean) {
    this.resumeAt=target
    if (!this.registered || this.controller.signal.aborted) return
    clearTimeout(this.timer)
    const now=Date.now()
    let wake=target??this.nextPoll
    // 预告生效后仅唤醒本地余量检查，到点再向来源核实。
    if (target && alerts) {
      const reminder=target-60*minute
      wake=reminder>now?reminder:Math.min(target,now+resetPollInterval)
    }
    this.timer=setTimeout(()=>this.poll(),Math.max(1,Math.min(wake-now,2_147_483_647)))
    this.timer.unref()
  }

  private poll() {
    if (this.controller.signal.aborted) return
    void this.update({},true).catch(()=>{
      this.nextPoll=Date.now()+resetPollInterval
      this.schedule(undefined,false)
    })
  }

  register() {
    this.server.handle(resetsRpc,input=>this.update(input))
    this.registered=true
    this.poll()
    return ()=>{clearTimeout(this.timer);this.controller.abort()}
  }
}
