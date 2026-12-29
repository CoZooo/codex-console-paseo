import { defineRpc } from '@getpaseo/plugin'
import { z } from 'zod'
import type { Account, QuotaWindow } from './types.ts'
import { quotaWindows } from './quota.ts'

export const sites = ['codex-resets.com','codex-reset.com'] as const
export const resetPollInterval = 15*60_000
const source = z.enum(sites)
export type Source = z.infer<typeof source>
export type FeedKey = 'status'|'resets'|'forecast'|'timeline'|'feed'|'service'
const time = z.number().int().positive()
const original = z.string().regex(/^https:\/\/x\.com\/[a-zA-Z0-9_]{1,32}\/status\/\d{1,24}$/)
const report = z.string().regex(/^https:\/\/status\.openai\.com\/incidents\/[a-zA-Z0-9_-]{1,64}$/)
const event = z.object({
  id:z.string(), at:time, kind:z.enum(['regular','banked','watch','scheduled','credit','post','milestone']),
  text:z.string(), sources:z.array(source), url:original.optional(), target:time.optional(),
  confirmedThrough:time.optional(),
  confirmed:z.boolean().optional(), audience:z.array(z.string()).optional(), users:z.number().optional(), score:z.number().optional(),
  announced:time.optional(), observed:z.boolean().optional(), reasons:z.array(z.string()).optional(),
  grant:z.enum(['announced','arriving','available','update']).optional(),
  expires:time.optional(),watchChance:z.number().optional(),watchWindow:z.string().optional(),
  growth:z.number().optional(),gapDays:z.number().optional(),incidentUrl:report.optional(),
})
export type ResetEvent = z.infer<typeof event>
const optionalNumber = z.number().optional()
const summary = z.object({total:z.number(),averageDays:optionalNumber,lastAt:time.optional()})
const wait = z.object({sample:z.number(),median:optionalNumber,mean:optionalNumber,longest:optionalNumber})
const forecast = z.object({
  p24:optionalNumber,p48:optionalNumber,signal:optionalNumber,paceDays:optionalNumber,
  windowStart:optionalNumber,windowEnd:optionalNumber,lastAt:time.optional(),updatedAt:time,
  global24:optionalNumber,global48:optionalNumber,globalCount:optionalNumber,bankedCount:optionalNumber,
  globalLastAt:time.optional(),globalWait:wait.optional(),wait:wait.optional(),
  history:z.array(time).optional(),
})
const update = z.object({at:time,state:z.string().optional(),body:z.string()})
const incident = z.object({
  id:z.string(),name:z.string(),at:time,resolvedAt:time.optional(),url:report.optional(),
  state:z.string().optional(),impact:z.string().optional(),surfaces:z.array(z.string()).optional(),
  updates:z.array(update).optional(),
})
const service = z.object({
  status:z.string(),checkedAt:time,surfaces:z.array(z.object({id:z.string(),status:z.string()})),
  incidents:z.array(incident),count:z.number(),recoveryMinutes:optionalNumber,
  open:optionalNumber,resolved:optionalNumber,compensated:optionalNumber,
})
export const resetPart = z.object({
  withdrawn:z.union([z.string(),z.array(z.string())]).optional(),
  events:z.array(event),summary:summary.optional(),forecast:forecast.optional(),service:service.optional(),stale:z.boolean().optional(),
})
export type ResetPart = z.infer<typeof resetPart>
export const resetHint = z.object({
  target:time.optional(), announced:time.optional(), latest:time.optional(),
  sources:z.array(source), expires:time,
})
export type ResetHint = z.infer<typeof resetHint>
const snapshot = resetPart.extend({
  checkedAt:time.optional(),alerts:z.boolean(),proxy:z.boolean(),hint:resetHint.optional(),
  upcoming:z.array(event).optional(),
  sources:z.array(z.object({site:source,at:time.optional(),status:z.enum(['ok','partial','offline'])})),
})
export type ResetSnapshot = z.infer<typeof snapshot>
export const resetsRpc = defineRpc({
  name:'console.resets',input:z.object({refresh:z.boolean().optional(),alerts:z.boolean().optional()}),output:snapshot,
})

export function earlyReset(period:QuotaWindow|undefined, hint:ResetHint|undefined, now:number) {
  if (!period?.resetAt || ![300,10080].includes(period.minutes) || !hint?.target || hint.expires <= now) return
  if (now < hint.target && hint.target < period.resetAt) return hint.target
}

export function resetAdvice(account:Account, hint:ResetHint|undefined, now:number) {
  if (!hint || hint.expires <= now || account.kind !== 'chatgpt' || !['ready','limited'].includes(account.status)) return
  if (hint.latest && hint.latest > (account.updatedAt ?? 0) && now - hint.latest < 86_400_000) return 'refresh'
  if (account.status !== 'ready' || !quotaWindows(account.plan,account.windows).some(w=>earlyReset(w,hint,now) && w.used < 100)) return
  if (account.error || !account.updatedAt || now-account.updatedAt>=3_600_000 || account.updatedAt>now) return 'stale'
  return 'remaining'
}
