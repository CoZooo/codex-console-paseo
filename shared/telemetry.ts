import { defineRpc } from '@getpaseo/plugin'
import { z } from 'zod'
import { usageRange } from './usageRange.ts'

const label = z.string().min(1).max(256)
const count = z.number().int().nonnegative()
const breakdown = z.object({ input: count, cached: count, output: count, reasoning: count })
const categories = z.object({
  messages: count, tools: count, paseo: count, skills: count, system: count,
  rules: count, mcp: count, agents: count, other: count,
})
const rate = z.number().nonnegative().optional()
const summary = breakdown.extend({
  requests: count, samples: count, speed: rate, peak: rate, firstToken: rate,
  visibleOnly: z.boolean().optional(),
})
const sample = breakdown.extend({
  at: count, model: label, provider: label.optional(),
  ttft: count.optional(), generationMs: count.optional(), speed: z.number().nonnegative().optional(),
  retries: count.optional(), success: z.boolean().optional(), compacted: z.boolean().optional(),
  visibleOnly: z.boolean().optional(),
  turnMs: count.optional(), turnTtft: count.optional(), turnSuccess: z.boolean().optional(),
})
const health = z.object({
  model: label, turns: count, failed: count, compactions: count,
  traced: count, retries: count, retrySamples: count, errors: count,
  firstToken: z.number().optional(), turnFirstToken: z.number().optional(), speed: z.number().optional(),
})
export const telemetryRpc = defineRpc({
  name: 'console.telemetry',
  input: z.object({
    range: usageRange.optional(),
    threadId: label.optional(), days: count.max(365).optional(), provider: label.optional(),
    weekly:z.boolean().optional(),scope:z.enum(['main','subagent']).optional(),
    model: label.optional(), route: label.optional(), accountId: label.optional(), offset: count.optional(),
  }),
  output: z.object({
    models: z.array(health), recent: z.array(sample), audit: z.array(sample),
    compactions: count, context: breakdown.extend({ at: count }).optional(),
    lastCompaction: z.object({ calls: count, turns: count.optional() }).optional(),
    categories: categories.optional(), summary: summary.optional(),
  }),
})

export type Telemetry = z.infer<typeof telemetryRpc.output>
export type TelemetryInput = z.infer<typeof telemetryRpc.input>
export type Sample = z.infer<typeof sample>
