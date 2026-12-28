import type { ResetHint } from './resets.ts'
export type Source = 'codex' | 'codex-plus' | 'magpie'
export type QuotaWindow = { minutes: number; used: number; resetAt: number | null }

export type Credential = {
  chatgptUserId?: string
  scope?: string
  gatewayIds?: string[]
  poolExcluded?: boolean
  fingerprintPin?: string
  current?: boolean
  quotaAt?: number
  source: Source
  ref: string
  kind: 'chatgpt' | 'api-key'
  email?: string
  label?: string
  userId?: string
  workspaceId?: string
  plan?: string
  accessToken?: string
  expiresAt?: number
  disabled?: boolean
  windows?: QuotaWindow[]
  baseUrl?: string
}
export type Identity = { id: string; credentials: Credential[] }

export type Account = {
  weekly?: Weekly
  id: string
  label: string
  email?: string
  workspace?: string
  plan?: string
  kind: Credential['kind']
  sources: Source[]
  note?: string
  priority?: number
  cooldownUntil?: number
  sourceStatus?: { source:Source; status:Account['status'] }[]
  excluded?: boolean
  defaultHidden?: boolean
  visibility?: 'show' | 'hide'
  windows: QuotaWindow[]
  status: 'ready' | 'expired' | 'unavailable' | 'limited' | 'disabled'
  updatedAt?: number
  error?: string
}
export type CapacityReading = {
  at:number
  capacity:number
  remaining:number
  dollars?:number
  dollarsLeft?:number
}
export type Weekly = {
  trend?:CapacityReading[]
  sampleStart?:number
  sampleEnd?:number
  sampleInput?:number
  sampleCached?:number
  sampleOutput?:number
  sampleUsed?:number
  importedRequests?:number
  calibration?:{start:number;end?:number;resetAt:number;plan?:string}
  intervals?:{from:number;to:number;usedFrom:number;usedTo:number;requests:number;tokens:number;included:boolean}[]
  confidence?:'low'|'medium'|'high'|'insufficient'
  sampleRequests?:number
  pricedRequests?:number
  unpricedModels?:string[]
  sampleDollars?:number
  blockedByUnpriced?:boolean
  historical?:boolean
  externalPercent?:number
  resetAt:number
  used:number
  capacity?:number
  remaining?:number
  dollars?:number
  dollarsLeft?:number
  sampleTokens:number
  samplePercent:number
  observations:number
  updatedAt:number
  reason?:string
}
export type Dashboard = {
  resetHint?: ResetHint
  accounts: Account[]
  hiddenAccounts?: Account[]
  hiddenIds?: string[]
  issues: string[]
  proxy: string | null
  defaultId: string | null
  agentChoice?: string | null
  pendingChoice?:string
  activeId?: string
  threadId?: string
  recommendedId?: string
  enabled: boolean
  managed?: boolean
  nativeContext?: boolean
  nativeUsed?: number
  nativeSize?: number
  sessionAccountId?: string
  sessionModel?: string
  modelWindow?: number
  rotation: boolean
  displayId: string | null
  shownId?: string
  refreshMode: 'manual' | 'shown' | 'all'
  strategy: 'balance' | 'reset' | 'priority'
  threshold: number
  events: {time:number;agent:string;from?:string;to?:string;reason:string}[]
}
export type Price = {
  input:number; cached:number; output:number
  longContextThreshold?:number; longInput?:number; longCached?:number; longOutput?:number
}
export type SessionDetail = {
  items: {at:number;model:string;provider?:string;input:number;cached:number;output:number;reasoning:number;cost?:number;estimated?:boolean}[]
  total: number
}
type Billing = {requests?:number; cost?:number; unpricedTokens?:number; legacyTokens?:number}
export type SessionStat = Billing & {
  threadId: string
  provider?: string
  parentId?: string
  model: string
  updatedAt: number
  input: number
  cached: number
  output: number
  reasoning: number
  contextUsed?: number
  contextSize?: number
  tokensPerSecond?: number
  files: string[]
}
export type UsageStats = Billing & {
  prices?: Record<string,Price>
  byProvider?: (Billing & {provider?:string;tokens:number})[]
  providers?: string[]
  availableModels?: string[]
  sessions: SessionStat[]
  daily: (Billing & Trend & {day: string; tokens: number})[]
  sessionCount?:number
  weekly?:{windows:{accountId:string;start:number;resetAt:number}[];unassignedTokens:number;missingWindowTokens:number}
  hourly?: (Billing & Trend & {at:number;end?:number; tokens:number})[]
  models: (Billing & {model: string; tokens: number; input?:number; cached?:number; output?:number})[]
  input: number
  cached: number
  output: number
  reasoning: number
}
type Trend={input?:number;cached?:number;output?:number;speed?:number;ttft?:number}
