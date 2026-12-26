import { defineRpc } from '@getpaseo/plugin'
import { z } from 'zod'
import { benchmarks,trends } from './benchmarks.ts'

const time=z.number().int().positive()
const count=z.number().int().nonnegative()
const rate=z.number().nonnegative().nullable()
const label=z.string().min(1).max(96)
const period={from:time,to:time}
const measurement=z.object({requests:count,speed:rate,devices:count.optional()})
const samples=measurement.extend({model:label})
const point=z.tuple([time,rate])
export const publicTokens=z.object({
  measuredSamples:count,observedTotalTokens:count.nullish(),inputTokens:count.nullish(),
  cachedInputTokens:count.nullish(),outputTokens:count.nullish(),reasoningTokens:count.nullish(),
})
const data=z.object({
  benchmarks,trends,
  alerts:z.object({at:time.optional(),rows:z.array(z.object({
    model:label,effort:label.optional(),score:rate,drop24:z.number().nullable(),drop48:z.number().nullable(),
  }))}),
  progress:z.object({at:time,answered:count,graded:count,total:count}),
  speed:z.object({...period,rows:z.array(samples.extend({
    spark:z.array(rate),sources:z.array(z.object({name:label,requests:count})),
  }))}),
  curves:z.object({...period,rows:z.array(z.object({model:label,points:z.array(point)}))}),
  usage:z.object({...period,totals:measurement,rows:z.array(samples.extend({
    efforts:z.array(measurement.extend({effort:label})),
  }))}),
  modes:z.object({...period,rows:z.array(z.object({
    model:label,mode:z.enum(['standard','fast','ultrafast']),speed:rate,ratio:rate,devices:count,
  }))}),
  ratings:z.object({...period,rows:z.array(z.object({
    model:label,effort:label,average:z.number().min(0).max(10).nullable(),count,
  }))}),
  quotas:z.object({at:time,rows:z.array(z.object({
    plan:label,minutes:count,at:time,until:time,samples:count,eligible:count.optional(),reported:count.optional(),
    median:rate,low:rate,high:rate,mean:rate,mix:z.array(z.object({model:label,share:z.number().min(0).max(1)})),
    otherShare:z.number().min(0).max(1).nullish(),tokenUsage:publicTokens.optional(),
  }))}),
  history:z.object({rows:z.array(z.object({at:time,values:z.tuple([rate,rate,rate])}))}),
})
export const radarData=data.extend({daily:data.shape.ratings}).partial()
export type RadarData=z.infer<typeof radarData>
export type RadarKey=keyof RadarData

export const radarRpc=defineRpc({
  name:'console.radar',
  input:z.object({section:radarData.keyof(),refresh:z.boolean().optional()}),
  output:z.object({data:radarData,at:time.optional(),status:z.enum(['ok','proxy','error','stale','disabled'])}),
})
