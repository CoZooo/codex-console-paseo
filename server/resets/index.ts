import type { PluginServerContext } from '@getpaseo/plugin/server'
import { resetPart, resetsRpc, sites, type FeedKey, type ResetEvent, type ResetHint, type ResetSnapshot } from '../../shared/resets.ts'
import type { Account } from '../../shared/types.ts'
import type { Preferences } from '../preferences.ts'
import { message } from '../messages.ts'
import { resetEndpoints, resetFeed, systemProxy } from '../proxy.ts'
import { parseFeed, mergeEvents } from './feeds.ts'
import { alertsFor, currentHint } from './signals.ts'
import { ResetCache } from './cache.ts'

const minute = 60_000
const keys = Object.keys(resetEndpoints) as FeedKey[]
const core:FeedKey[] = ['status','forecast','timeline']

export class ResetTracker {
  private cache:ResetCache
  private pending = new Map<FeedKey,Promise<void>>()
  private attempts = new Map<FeedKey,number>()
  private controller = new AbortController()
  private notifying?:Promise<void>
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

  private async read(key:FeedKey, proxy:NonNullable<Awaited<ReturnType<typeof systemProxy>>>,force:boolean) {
    if (this.pending.has(key)) return this.pending.get(key)
    const last=this.cache.entries.get(key)
    const ttl=core.includes(key)?5*minute:15*minute
    const now=Date.now()
    const elapsed=now-(this.attempts.get(key)??0)
    if (elapsed<30_000 || (!force && last && !last.failed && elapsed<ttl-5000)) return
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
      if (live && (part.restored || part.failed || part.data.stale || now-part.at>15*minute)) return []
      return [part]
    })
  }

  async hint():Promise<ResetHint|undefined> {
    await this.cache.ready
    const trusted=this.parts(core).filter(p=>!p.data.stale)
    return currentHint(mergeEvents(trusted.flatMap(p=>p.data.events)),Date.now())
  }

  private async notify(events:ResetEvent[]) {
    const prefs=await this.settings.read()
    if (!prefs.resetAlerts || this.controller.signal.aborted) return
    const now=Date.now()
    const planned=currentHint(events,now)?.target
    const accounts=planned && planned-now<=60*minute ? await this.accounts() : []
    for (const alert of alertsFor(events,prefs,accounts,now)) {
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
    if (proxy && !this.controller.signal.aborted) {
      await Promise.all((background?core:keys).map(key=>this.read(key,proxy,refresh)))
      this.cache.reconcile()
      await this.cache.save()
      if ((await this.settings.read()).resetAlerts && !this.notifying) {
        const active=mergeEvents(this.parts(core,true).flatMap(p=>p.data.events))
        this.notifying=this.notify(active).finally(()=>{this.notifying=undefined})
      }
      await this.notifying?.catch(()=>{})
    }
    const parts=this.parts(keys)
    const sources=sites.map(site=>{
      const wanted=keys.filter(key=>resetEndpoints[key][0]===site)
      const present=this.parts(wanted)
      const fresh=present.filter(p=>!p.restored&&!p.failed&&!p.data.stale)
      return {site,at:present.length?Math.max(...present.map(p=>p.at)):undefined,
        status:!proxy||!fresh.length?'offline' as const:fresh.length<wanted.length?'partial' as const:'ok' as const}
    })
    return {
      alerts:(await this.settings.read()).resetAlerts,proxy:!!proxy,sources,hint:await this.hint(),
      events:mergeEvents(parts.flatMap(p=>p.data.events)),
      checkedAt:parts.length?Math.max(...parts.map(p=>p.at)):undefined,
      forecast:parts.find(p=>p.data.forecast)?.data.forecast,
      service:parts.find(p=>p.data.service)?.data.service,
      summary:parts.find(p=>p.data.summary)?.data.summary,
    }
  }

  register() {
    this.server.handle(resetsRpc,input=>this.update(input))
    const poll=async()=>{
      if ((await this.settings.read()).resetAlerts && !this.controller.signal.aborted) await this.update({},true)
    }
    const timer=setInterval(()=>void poll().catch(()=>{}),5*minute)
    timer.unref()
    void poll().catch(()=>{})
    return ()=>{clearInterval(timer);this.controller.abort()}
  }
}
