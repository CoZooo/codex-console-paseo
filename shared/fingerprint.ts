import {defineRpc} from '@getpaseo/plugin'
import {z} from 'zod'

const id=z.string().min(1).max(160)
const model=z.string().trim().min(1).max(200).regex(/^[\p{L}\p{N}][\p{L}\p{N}./:_()+ -]*$/u)
const index=z.number().int().nonnegative()
const effort=z.enum(['default','none','minimal','low','medium','high','xhigh','max','ultra','persistent'])
export const fingerprintEfforts=effort.options
const failure=z.enum(['proxy','download','invalidBank','missingBank','storage','busy','missing','invalidTarget',
  'unavailable','auth','rateLimit','network','timeout','invalidReply','refused','unsupported','cancelled',
  'insufficient','scoring','noFailures','invalidInput'])
const challenge=z.object({id,expected_count:z.number().int().min(80).max(512),prompt:z.string().min(1).max(4096)})
const prompts=z.array(challenge).length(3)
const bank=z.object({version:id,builtAt:z.string(),models:z.array(z.string()),samples:index,checkedAt:index})
const source=z.object({
  id,name:z.string(),kind:z.enum(['magpie','codex-plus','subscription']),models:z.array(model),error:failure.optional(),
  efforts:z.record(model,z.array(effort)).optional(),
})
const target=z.object({account:id,model,effort:effort.optional()})
const sample=z.object({
  state:z.enum(['queued','running','ok','failed','cancelled']),count:index,attempts:index,
  numbers:z.array(z.number().int().min(1).max(355)).max(512).optional(),
  error:failure.optional(),duration:index.optional(),responseModel:z.string().optional(),
  routedModel:z.string().optional(),routedProvider:z.string().optional(),
  input:index.optional(),output:index.optional(),protocol:z.enum(['responses','chat_completions','messages']).optional(),
})
const result=target.extend({
  name:z.string(),samples:z.array(sample).length(3),error:failure.optional(),modelLike:z.boolean().optional(),
  ranking:z.array(z.object({model:z.string(),name:z.string(),family:z.string(),score:z.number(),probability:z.number().nullable()})),
})
const summary=z.object({
  id,startedAt:index,endedAt:index.optional(),state:z.enum(['running','done','cancelled','failed']),
  manual:z.boolean(),total:index,ok:index,failed:index,version:z.string(),label:z.string(),prediction:z.string().optional(),
})
const job=summary.extend({
  prompts,targets:z.array(result).min(1).max(24),parallel:index,effort,timeout:index,error:failure.optional(),
})
const command=z.discriminatedUnion('action',[
  z.object({action:z.literal('state')}),z.object({action:z.literal('catalog')}),
  z.object({action:z.literal('update'),force:z.boolean().optional()}),
  z.object({action:z.literal('newPrompts')}),
  z.object({action:z.literal('start'),targets:z.array(target).min(1).max(24),
    parallel:z.number().int().min(1).max(3),effort,timeout:z.number().int().min(15).max(300)}),
  z.object({action:z.literal('manual'),prompts,replies:z.array(z.string().max(32768)).length(3),label:z.string().trim().max(120).optional()}),
  z.object({action:z.literal('retry'),id,target:index.max(23).optional(),sample:index.max(2).optional()}),
  z.object({action:z.literal('cancel'),id}),z.object({action:z.literal('detail'),id}),z.object({action:z.literal('clear')}),
]).refine(cmd=>cmd.action!=='retry'||cmd.sample===undefined||cmd.target!==undefined)
const state=z.object({
  bank:bank.optional(),updating:z.boolean(),bankError:failure.optional(),error:failure.optional(),
  active:job.optional(),history:z.array(summary),detail:job.optional(),catalog:z.array(source).optional(),prompts:prompts.optional(),
})
export const fingerprintRpc=defineRpc({name:'console.fingerprint',input:command,output:state})
export const fingerprintJob=job
export const fingerprintFailure=failure
export const fingerprintModel=model
export type FingerprintState=z.infer<typeof state>
export type Command=z.infer<typeof command>
export type BankInfo=z.infer<typeof bank>
export type Challenge=z.infer<typeof challenge>
export type Source=z.infer<typeof source>
export type Target=z.infer<typeof target>
export type Sample=z.infer<typeof sample>
export type Result=z.infer<typeof result>
export type Job=z.infer<typeof job>
export type Summary=z.infer<typeof summary>
export type Failure=z.infer<typeof failure>
export type Effort=z.infer<typeof effort>

const fallback:Effort[]=['low','medium','high','xhigh']

export function modelEfforts(source:Source|undefined,model:string) {
  return source?.efforts && Object.hasOwn(source.efforts,model) ? source.efforts[model] : fallback
}

export function supportsEffort(source:Source|undefined,model:string,value:Effort) {
  return value==='default'||modelEfforts(source,model).includes(value)
}
