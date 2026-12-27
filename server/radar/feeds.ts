import { z } from 'zod'
import { publicTokens, radarData, type RadarData, type RadarKey } from '../../shared/radar.ts'
import { parseBenchmarks,parseTrends } from './benchmarks.ts'
import { acceptsWindow } from '../../shared/quota.ts'

const date=z.string().transform(s=>Date.parse(s)).pipe(z.number().int().positive())
const count=z.number().int().nonnegative()
const label=z.string().min(1).max(96).regex(/^[\w.+:/ -]+$/)
const rate=z.number().nonnegative().nullish().transform(n=>n??null)
const money=count.nullable().transform(v=>v===null?null:v/1e6)
const period=z.object({from:date,to:date})
const live=period.extend({ok:z.literal(true),demo:z.literal(false),complete:z.literal(true)})
const speed=live.extend({unit:z.literal('tok/s'),contract:z.literal('deng-speed-public/1')})
const measure=z.object({requests:count,outputTokS:rate,speedDevices:count.optional()})
const usage=live.extend({source:z.literal('codex'),window:z.literal('2h'),totals:measure,
  models:z.array(measure.extend({model:label,efforts:z.array(measure.extend({effort:label})).max(32)})).max(128)})
const group=z.object({
  vendor:z.literal('openai'),sampleBasis:z.literal('account_window'),tier:z.null(),
  window:z.union([
    z.object({kind:z.literal('fiveHour'),minutes:z.literal(300),name:z.null()}),
    z.object({kind:z.literal('sevenDay'),minutes:z.literal(10080),name:z.null()}),
  ]),
  plan:label,updatedAt:date,sampleCount:count,reportedAccountSamples:count.optional(),eligibleAccountSamples:count.optional(),
  freshForSeconds:count.min(1).max(604800),dataStatus:z.string(),
  lowMicroUsd:money,highMicroUsd:money,capMicroUsd:money,weightedMeanCapMicroUsd:money.optional(),
  mix:z.array(z.object({model:label,share:z.number().min(0).max(1)})).max(32),
  otherShare:z.number().min(0).max(1).nullish(),tokenUsage:publicTokens.nullish(),
})

function quotas(raw:unknown) {
  const data=z.object({contract:z.literal('deng-quota-estimates/1'),enabled:z.literal(true),
    asOf:date,minimumDevices:count.min(1),groups:z.array(z.unknown()).max(512)}).parse(raw)
  type Row=NonNullable<RadarData['quotas']>['rows'][number]
  const rows=new Map<string,Row>()
  for (const entry of data.groups) {
    const parsed=group.safeParse(entry)
    if (!parsed.success) continue
    const g=parsed.data
    if (!acceptsWindow(g.plan,g.window.minutes)) continue
    const id=g.plan+':'+g.window.minutes
    if ((rows.get(id)?.at??0)>=g.updatedAt || g.updatedAt>data.asOf+120_000) continue
    const valid=g.dataStatus==='available' && g.sampleCount>=data.minimumDevices &&
      g.capMicroUsd!==null && g.lowMicroUsd!==null && g.highMicroUsd!==null && g.lowMicroUsd<=g.highMicroUsd
    rows.set(id,{
      plan:g.plan,minutes:g.window.minutes,at:g.updatedAt,until:g.updatedAt+g.freshForSeconds*1000,
      samples:g.sampleCount,eligible:g.eligibleAccountSamples,reported:g.reportedAccountSamples,
      low:valid?g.lowMicroUsd:null,high:valid?g.highMicroUsd:null,median:valid?g.capMicroUsd:null,
      mean:valid?g.weightedMeanCapMicroUsd??null:null,mix:valid?g.mix:[],
      otherShare:valid?g.otherShare:undefined,tokenUsage:valid?g.tokenUsage??undefined:undefined,
    })
  }
  return {at:data.asOf,rows:[...rows.values()]}
}

function measurement(v:z.infer<typeof measure>) {
  return {requests:v.requests,speed:v.outputTokS,devices:v.speedDevices}
}

function warnings(raw:unknown) {
  const obj=z.record(z.string(),z.unknown())
  const body=obj.parse(raw)
  const data=obj.parse(body.data??body)
  const input=data.degradation_alerts??data.alerts??data.degradation
  const alerts=z.array(obj).max(256).parse(Array.isArray(input)?input:obj.parse(input).items)
  const source=data.source_updated_at??data.generated_at
  const times=(typeof source==='object' && source?Object.values(source):[source])
    .map(x=>date.safeParse(x)).flatMap(v=>v.success?[v.data]:[])
  const num=(x:unknown)=>typeof x==='number' && Number.isFinite(x)?x:null
  const rows=alerts.flatMap(item=>{
    const model=label.safeParse(item.model)
    const score=num(item.current_iq??item.iq)
    const drop12=num(item.degradation_12h_iq??item.drop_12h??item.drop12h)
    if (!model.success || score===null || score<0 || !drop12 || drop12<0) return []
    const diff=(hours:number)=>{
      const average=num(item['average_iq_'+hours+'h'])
      return num(item['from_'+hours+'h_average_iq'])??(average===null?null:average-score)
    }
    const drop24=diff(24),drop48=diff(48)
    if ((drop24??0)<7 && (drop48??0)<9) return []
    return [{model:model.data,effort:label.safeParse(item.effort).data,score,drop24,drop48}]
  })
  return {at:times.length?Math.max(...times):undefined,rows}
}

function project(section:RadarKey,raw:unknown):RadarData {
  switch(section) {
    case 'alerts': return {alerts:warnings(raw)}
    case 'benchmarks': return {benchmarks:parseBenchmarks(z.string().parse(raw))}
    case 'trends': return {trends:parseTrends(raw)}
    case 'progress': {
      const {observed_at,answered,graded,total}=z.object({observed_at:date,answered:count,graded:count,total:count}).parse(raw)
      return {progress:{at:observed_at,answered,graded,total}}
    }
    case 'daily':
    case 'ratings': {
      const {since,until,models}=z.object({ok:z.literal(true),since:date,until:date,
        window_hours:z.literal(section==='daily'?24:168),models:z.array(z.object({
          id:label,average:rate,count,
        })).max(256)}).parse(raw)
      const rows=models.flatMap(({id,average,count})=>{
        const split=id.lastIndexOf('-')
        return split<=0?[]:[{model:id.slice(0,split),effort:id.slice(split+1),average,count}]
      })
      return {[section]:{from:since,to:until,rows}}
    }
    case 'speed': {
      const {from,to,items}=speed.extend({kind:z.literal('models'),window:z.literal('5m'),
        items:z.array(measure.extend({model:label,spark:z.array(rate).max(120).default([]),
          harnessRequests:z.array(z.object({source:label,requests:count})).max(64).default([])})).max(128)}).parse(raw)
      return {speed:{from,to,rows:items.map(v=>({...measurement(v),model:v.model,spark:v.spark,
        sources:v.harnessRequests.map(r=>({name:r.source,requests:r.requests}))}))}}
    }
    case 'usage': {
      const {sections}=z.object({ok:z.literal(true),demo:z.literal(false),sections:z.object({practical2h:usage})}).parse(raw)
      const {from,to,totals,models}=sections.practical2h
      const rows=models.map(v=>({...measurement(v),model:v.model,efforts:v.efforts.map(e=>({...measurement(e),effort:e.effort}))}))
      if (rows.reduce((n,r)=>n+r.requests,0)!==totals.requests ||
        rows.some(r=>r.efforts.reduce((n,e)=>n+e.requests,0)!==r.requests)) throw Error('usage')
      return {usage:{from,to,rows,totals:measurement(totals)}}
    }
    case 'modes': {
      const {from,to,rows}=period.extend({ok:z.literal(true),complete:z.literal(true),window:z.literal('7d'),
        provider:z.literal('openai'),source:z.literal('codex'),rows:z.array(z.object({
          model:label,mode:z.enum(['standard','fast','ultrafast']),status:z.string(),
          equalDeviceScreening:z.object({timedDevices:count,outputTokS:rate,relativeToStandard:rate}).nullish(),
        })).max(256)}).parse(raw)
      return {modes:{from,to,rows:rows.flatMap(({model,mode,status,equalDeviceScreening:sample})=>
        status==='available' && sample?[{model,mode,speed:sample.outputTokS,ratio:sample.relativeToStandard,devices:sample.timedDevices}]:[])}}
    }
    case 'curves': {
      const {from,to,models}=speed.extend({kind:z.literal('curves'),window:z.literal('24h'),
        models:z.array(z.object({model:label,points:z.array(z.tuple([count,rate],z.unknown())).max(320)})).max(128)}).parse(raw)
      return {curves:{from,to,rows:models.flatMap(({model,points})=>{
        const hours=new Map<number,number[]>()
        for (const [at,n] of points) {
          const hour=Math.floor(at/3_600_000)*3_600_000
          if (!hours.has(hour)) hours.set(hour,[])
          if (n!==null) hours.get(hour)!.push(n)
        }
        const series=Array.from(hours,([at,values]):[number,number|null]=>[
          at,values.length?values.reduce((a,b)=>a+b,0)/values.length:null,
        ]).sort((a,b)=>a[0]-b[0])
        return series.some(p=>p[1]!==null)?[{model,points:series}]:[]
      })}}
    }
    case 'quotas': return {quotas:quotas(raw)}
    case 'history': {
      const {rows}=z.object({method:z.literal('weighted_mean'),rows:z.array(z.object({
        at:count,values:z.tuple([money,money,money]),
      })).max(1000)}).parse(raw)
      const now=Date.now()
      return {history:{rows:rows.filter(r=>r.at>=now-7*86_400_000 && r.at<=now).sort((a,b)=>a.at-b.at)}}
    }
  }
}

export function parseRadar(section:RadarKey,raw:unknown) {
  const data=radarData.parse(project(section,raw))
  const part=data[section]
  if (!part || ('from' in part && part.to<=part.from)) throw Error('radar')
  return data
}
