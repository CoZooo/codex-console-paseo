import { z } from 'zod'

const translated = z.object({zh:z.string(), en:z.string()})
const label = z.string().min(1).max(96)
const time = z.number().int().positive()
const score = z.number().min(0).max(150)
const amount = z.number().nonnegative().optional()
const tier = z.object({model:label,effort:label})
const task = z.object({
  task:z.enum(['combined','pompeii','pelican','candy','nailong']),
  percent:z.number().min(0).max(100),weight:score,cost:amount,seconds:amount,
})
const four = z.object({
  score,cost:amount,minutes:amount,composite:amount,
  frontier:z.array(z.enum(['cost','time','composite'])),
})
const benchmark = tier.extend({
  score,cost:amount,seconds:amount,average:score.optional(),
  tests:z.array(task),four:four.optional(),pick:z.boolean().optional(),
})
export const benchmarks = z.object({
  at:time.optional(),startedAt:time.optional(),tasks:z.union([z.literal(4),z.literal(5)]),
  rows:z.array(benchmark).min(1).max(128),note:translated.optional(),
  recommendations:z.array(z.object({title:z.string(),model:z.string()})),
  news:z.array(z.object({
    at:time,title:translated,summary:translated.optional(),featured:z.boolean(),url:z.string().optional(),
  })),
})
export type Benchmark = z.infer<typeof benchmark>
export type Benchmarks = z.infer<typeof benchmarks>

// 第三列是连续区段；更换题库或档位缺测时，曲线必须断开。
export const trends = z.object({
  series:z.array(tier.extend({points:z.array(z.tuple([time,score,z.number().int().nonnegative()]))})).min(1),
})
export type Trends = z.infer<typeof trends>
