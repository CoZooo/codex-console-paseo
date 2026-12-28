import { defineRpc } from '@getpaseo/plugin'
import { z } from 'zod'
import { resetHint } from './resets.ts'
import { usageRange } from './usageRange.ts'

const id = z.string().min(1).max(256)
const target = z.object({agentId: id.optional()})
const window = z.object({ minutes: z.number(), used: z.number(), resetAt: z.number().nullable() })
const source = z.enum(['codex', 'codex-plus', 'magpie'])
const status = z.enum(['ready', 'expired', 'unavailable', 'limited', 'disabled'])
export const accountVisibility = z.enum(['show','hide'])
export const policy = {
  refreshMode: z.enum(['manual','shown','all']),
  strategy: z.enum(['balance','reset','priority']),
  threshold: z.number().int().min(0).max(50),
}
const amount = z.number().min(0).max(1e6)
export const calibration = z.object({start:z.number(),end:z.number().optional(),resetAt:z.number(),plan:z.string().optional()})
export const calibrationRpc = defineRpc({
  name:'console.calibration',input:z.object({id,action:z.enum(['start','finish','clear'])}),
  output:z.object({ok:z.boolean()}),
})
export const price = z.object({
  input:amount, cached:amount, output:amount,
  longContextThreshold:z.number().int().positive().max(1e9).optional(),
  longInput:amount.optional(), longCached:amount.optional(), longOutput:amount.optional(),
}).refine(p => {
  const tier = [p.longContextThreshold,p.longInput,p.longCached,p.longOutput]
  return tier.every(v=>v===undefined) || tier.every(v=>v!==undefined)
})
const account = z.object({
  weekly:z.object({
    trend:z.array(z.object({
      at:z.number(),capacity:z.number(),remaining:z.number(),
      dollars:z.number().optional(),dollarsLeft:z.number().optional(),
    })).max(32).optional(),
    sampleStart:z.number().optional(),sampleEnd:z.number().optional(),
    sampleInput:z.number().optional(),sampleCached:z.number().optional(),sampleOutput:z.number().optional(),
    sampleUsed:z.number().optional(),calibration:calibration.optional(),
    importedRequests:z.number().optional(),
    intervals:z.array(z.object({
      from:z.number(),to:z.number(),usedFrom:z.number(),usedTo:z.number(),
      requests:z.number(),tokens:z.number(),included:z.boolean(),
    })).optional(),
    pricedRequests:z.number().optional(),unpricedModels:z.array(z.string()).optional(),
    sampleDollars:z.number().optional(),blockedByUnpriced:z.boolean().optional(),
    confidence:z.enum(['low','medium','high','insufficient']).optional(),sampleRequests:z.number().optional(),
    historical:z.boolean().optional(),externalPercent:z.number().optional(),
    resetAt:z.number(),used:z.number(),capacity:z.number().optional(),remaining:z.number().optional(),
    dollars:z.number().optional(),dollarsLeft:z.number().optional(),sampleTokens:z.number(),samplePercent:z.number(),
    observations:z.number(),updatedAt:z.number(),reason:z.string().optional(),
  }).optional(),
  id, label: z.string(), email: z.string().optional(), workspace: z.string().optional(),
  plan: z.string().optional(), kind: z.enum(['chatgpt', 'api-key']),
  sources: z.array(source), note:z.string().optional(), priority:z.number().optional(),
  sourceStatus:z.array(z.object({source,status})).optional(), cooldownUntil:z.number().optional(),
  excluded: z.boolean().optional(),
  defaultHidden:z.boolean().optional(), visibility:accountVisibility.optional(),
  windows: z.array(window), status,
  updatedAt: z.number().optional(), error: z.string().optional(),
})
const output = z.object({
  resetHint:resetHint.optional(),
  ...policy, displayId:id.nullable(), shownId:id.optional(),
  events:z.array(z.object({time:z.number(),agent:id,from:id.optional(),to:id.optional(),reason:z.string()})),
  accounts: z.array(account), hiddenAccounts:z.array(account).optional(), hiddenIds:z.array(id).optional(),
  issues: z.array(z.string()), proxy: z.string().nullable(),
  defaultId: id.nullable(), agentChoice: id.nullable().optional(), activeId: id.optional(),
  pendingChoice:id.optional(),
  threadId: id.optional(), recommendedId: id.optional(), enabled: z.boolean(),
  managed: z.boolean().optional(), rotation: z.boolean(),
  nativeContext:z.boolean().optional(),
  nativeUsed:z.number().int().nonnegative().optional(),
  nativeSize:z.number().int().positive().optional(),
  sessionAccountId:id.optional(),sessionModel:id.optional(),
  modelWindow:z.number().int().positive().optional(),
})
const counts = {input: z.number(), cached: z.number(), output: z.number(), reasoning: z.number()}
export const dashboardRpc = defineRpc({name: 'console.dashboard', input: target.extend({
  includeTrend:z.boolean().optional(),model:id.optional(),
}), output})
export const refreshRpc = defineRpc({name: 'console.refresh', input: target.extend({id: id.optional()}), output})
export const selectRpc = defineRpc({name: 'console.select', input: target.extend({id: id.nullable()}), output})
export const enableRpc = defineRpc({name: 'console.enable', input: z.object({enabled:z.boolean()}), output})
export const rotationRpc = defineRpc({name: 'console.rotation', input: z.object({rotation:z.boolean()}), output})
export const excludeRpc = defineRpc({name: 'console.exclude', input: z.object({id,excluded:z.boolean()}), output})
export const displayRpc = defineRpc({name:'console.display',input:z.object({id:id.nullable()}),output})
export const editRpc = defineRpc({name:'console.edit',input:z.object({
  id, note:z.string().trim().max(40).optional(), move:z.enum(['up','down']).optional(),
  clearCooldown:z.boolean().optional(),visibility:accountVisibility.or(z.literal('auto')).optional(),
}),output})
export const policyRpc = defineRpc({name:'console.policy',input:z.object(policy).partial(),output})
export const priceRpc = defineRpc({
  name:'console.price',input:z.object({model:id,price:price.nullable()}),output:z.object({ok:z.boolean()}),
})
export const pricingRpc = defineRpc({
  name:'console.pricing',input:z.object({}),output:z.object({models:z.array(z.object({
    model:id, aliases:z.array(z.string()), seen:z.boolean(), standard:price.optional(), custom:price.optional(),
  }))}),
})
export const resetPricingRpc = defineRpc({
  name:'console.reset-pricing',input:z.object({confirm:z.literal(true)}),output:z.object({ok:z.boolean()}),
})
const filter = z.object({
  range:usageRange.optional(),
  weekly:z.boolean().optional(),scope:z.enum(['main','subagent']).optional(),
  sort:z.enum(['recent','tokens','cost']).optional(),
  accountId:id.optional(),
  days:z.number().int().min(0).max(365).optional(),model:id.optional(),provider:id.optional(),
})
export const auditRpc = defineRpc({
  name:'console.audit',
  input:filter.extend({threadId:id,offset:z.number().int().nonnegative().optional()}),
  output:z.object({total:z.number(),items:z.array(z.object({
    ...counts, at:z.number(),model:z.string(),provider:z.string().optional(),cost:z.number().optional(),estimated:z.boolean().optional(),
  }))}),
})
const billing = {
  requests:z.number().optional(),cost:z.number().optional(),
  unpricedTokens:z.number().optional(),legacyTokens:z.number().optional(),
}
const trend={input:z.number().optional(),cached:z.number().optional(),output:z.number().optional(),
  speed:z.number().optional(),ttft:z.number().optional()}
export const statsRpc = defineRpc({
  name: 'console.stats',
  input:filter.extend({
    threadId:id.optional(), parentThread:id.optional(), sessionSearch:id.optional(),
    sessionOffset:z.number().int().nonnegative().optional(),
  }),
  output: z.object({
    ...counts,...billing,prices:z.record(z.string(),price).optional(),
    byProvider:z.array(z.object({...billing,provider:z.string().optional(),tokens:z.number()})).optional(),
    providers:z.array(z.string()).optional(), availableModels:z.array(z.string()).optional(),
    sessions: z.array(z.object({
      ...counts,...billing, threadId: id, parentId: id.optional(), provider: z.string().optional(), model: z.string(), updatedAt: z.number(),
      contextUsed: z.number().optional(), contextSize: z.number().optional(),
      tokensPerSecond: z.number().optional(), files: z.array(z.string()),
    })),
    daily: z.array(z.object({...billing,...trend,day:z.string(), tokens:z.number()})),
    weekly:z.object({
      windows:z.array(z.object({accountId:id,start:z.number(),resetAt:z.number()})),
      unassignedTokens:z.number(),missingWindowTokens:z.number(),
    }).optional(),
    sessionCount:z.number().optional(),
    hourly: z.array(z.object({...billing,...trend,at:z.number(),end:z.number().optional(),tokens:z.number()})).optional(),
    models: z.array(z.object({...billing,model:z.string(),tokens:z.number(),input:z.number().optional(),
      cached:z.number().optional(),output:z.number().optional()})),
  }),
})
