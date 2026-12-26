import type { PluginServerContext } from '@getpaseo/plugin/server'
import { radarRpc,type RadarData,type RadarKey } from '../../shared/radar.ts'
import { radarFeed,systemProxy } from '../proxy.ts'
import { parseRadar } from './feeds.ts'
import type { Preferences } from '../preferences.ts'

type Cached={data:RadarData;at:number}
const ttl:Record<RadarKey,number>={
  benchmarks:900,trends:1800,progress:60,ratings:300,daily:300,alerts:300,
  speed:30,curves:300,usage:60,modes:300,quotas:60,history:900,
}

export function registerRadar(server:PluginServerContext,settings:Preferences,proxy=systemProxy,load=radarFeed) {
  const cache=new Map<RadarKey,Cached>()
  const pending=new Map<RadarKey,Promise<Cached>>()
  const attempts=new Map<RadarKey,number>()
  let stop=new AbortController()
  const unsubscribe=settings.onChange(({appearance})=>{
    if (appearance.showRadar || (!pending.size && !attempts.size)) return
    stop.abort()
    stop=new AbortController()
    pending.clear()
    attempts.clear()
    cache.clear()
  })

  const disabled={data:{},status:'disabled' as const}
  server.handle(radarRpc,async({section,refresh})=>{
    const lifetime=stop.signal
    if (!(await settings.read()).appearance.showRadar || lifetime.aborted) return disabled
    const route=await proxy()
    if (!(await settings.read()).appearance.showRadar || lifetime.aborted) return disabled
    const now=Date.now()
    const last=cache.get(section)
    const backup=last && now-last.at<24*3_600_000?last:{data:{}}
    if (!route) return {...backup,status:'proxy' as const}
    const age=now-(attempts.get(section)??0)
    if (last && !refresh && now-last.at<ttl[section]*1000-1000) return {...last,status:'ok' as const}
    let job=pending.get(section)
    if (!job && age<10_000) {
      return {...backup,status:last && now-last.at<ttl[section]*1000?'ok' as const:last?'stale' as const:'error' as const}
    }
    if (!job) {
      attempts.set(section,now)
      const signal=AbortSignal.any([lifetime,AbortSignal.timeout(16_000)])
      job=load(section,route,signal).then(raw=>{
        signal.throwIfAborted()
        const data=parseRadar(section,raw)
        const item={data,at:Date.now()}
        cache.set(section,item)
        return item
      }).finally(()=>{if (pending.get(section)===job) pending.delete(section)})
      pending.set(section,job)
    }
    try {
      const result=await job
      return !lifetime.aborted?{...result,status:'ok' as const}:disabled
    }
    catch { return lifetime.aborted?disabled:{...backup,status:'at' in backup?'stale' as const:'error' as const} }
  })
  return ()=>{unsubscribe();stop.abort()}
}
