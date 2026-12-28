import { plusHistory } from './plus.ts'
import { mergeDevices } from './devices.ts'
import { magpieHistory } from './magpie.ts'
import { nativeHistory } from './native.ts'
import { deduplicate, enrich, type TrendCache } from './estimate.ts'
import { checkpoint, readOwners, storeHistory, withSessionUsage } from './ledger.ts'
import { reconcile } from './reconcile.ts'
import { readResponseIndex } from '../stats/index.ts'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Evidence } from './types.ts'
import type { Account, Identity, Price, Weekly } from '../../shared/types.ts'

export class History {
  private current?: {key:string; at:number; reading:Promise<Evidence>}
  private collected:Evidence = {points:[],requests:[]}
  private combined?:{source:Evidence; evidence:Evidence; trends:TrendCache}
  private older?:{at:number;key:string;pending:Promise<void>}

  invalidateDevices() {
    this.combined=undefined
  }

  async exportEvidence():Promise<Evidence> {
    return await this.current?.reading ?? {points:[],requests:[]}
  }

  async attribution() {
    const evidence = await this.current?.reading
    const active = new Map(evidence?.requests.map(row=>[row.requestId,row.id]))
    try {
      const archive=readOwners()
      for(const [id,owner] of archive) if(!active.has(id)) active.set(id,owner)
    } catch {return active}
    return active
  }

  async backfill(identities:Identity[],roots:string[]) {
    const now=Date.now()
    const key=JSON.stringify([roots,identities.map(i=>i.id).sort()])
    if(this.older?.key===key && now-this.older.at<3600000)return this.older.pending
    const pending=(async()=>{
      const actual=await readResponseIndex(roots,365)
      const owners=readOwners(undefined,true,false)
      const {recovered}=await reconcile({points:[],requests:[]},actual,now,identities,owners)
      const extra=recovered.filter(r=>!owners.has(r.requestId))
      if(extra.length)storeHistory(extra,now)
    })()
    this.older={at:now,key,pending}
    try {await pending}
    catch(error) {
      if(this.older?.pending===pending)this.older=undefined
      throw error
    }
  }

  async models(hidden?:ReadonlySet<string>) {
    const evidence = await this.current?.reading
    return new Set(evidence?.requests.filter(row=>!hidden?.has(row.id)).map(row=>row.model))
  }

  observe(evidence:Evidence) {
    this.collected.points.push(...evidence.points)
    this.collected.requests.push(...evidence.requests)
    this.current = undefined
  }

  async apply(accounts:Account[],identities:Identity[],prices:Record<string,Price>,calibrations?:Record<string,Weekly['calibration']>,includeTrend=false) {
    const now = Date.now()
    const plans = new Map(accounts.map(a=>[a.id,a.plan]))
    const key = JSON.stringify(identities.map(i => [i.id,plans.get(i.id),...i.credentials.map(c => c.ref)]))
    if (!this.current || this.current.key !== key || now-this.current.at > 30000) {
      const captured = this.collected
      this.collected = {points:[],requests:[]}
      const reading = Promise.all([
        Promise.allSettled([plusHistory(identities,now), magpieHistory(identities,now), nativeHistory(identities,now)]),
        readResponseIndex([process.env.CODEX_HOME || join(homedir(),'.codex')],28).catch(()=>new Map()),
      ]).then(async ([results,actual]) => {
        const sources = results.flatMap(r => r.status === 'fulfilled' ? [r.value] : [])
        const batch = withSessionUsage([...sources,captured],actual)
        // 网关归档常没有套餐；当前登录只能用来补刚采集的读数。
        for (const p of batch.points) if (p.at >= now-120_000 && p.at <= now) p.plan ??= plans.get(p.id)
        let base:Evidence
        try { base=deduplicate([checkpoint(batch,now)]) }
        catch { return deduplicate([batch]) }
        try {
          const archived=readOwners(undefined,true,false)
          const {recovered,evidence}=await reconcile(base,actual,now,identities,archived)
          const additions=recovered.filter(r=>!archived.has(r.requestId))
          if(additions.length) {
            try { storeHistory(additions,now) }
            catch { console.warn('capacity.history.write-failed') }
          }
          return evidence
        } catch {console.warn('capacity.history.reconciliation-failed');return base}
      })
      this.current = {key,at:now,reading}
    }
    const source=await this.current.reading
    if (this.combined?.source!==source) this.combined={source,evidence:mergeDevices(source,now),trends:new Map()}
    enrich(accounts,this.combined.evidence,prices,now,calibrations,includeTrend ? this.combined.trends : undefined)
  }
}
