import { message } from './messages.ts'
import { z } from 'zod'
import { readBody, viaProxy } from './proxy.ts'
import type { Credential, QuotaWindow } from '../shared/types.ts'
import { quotaWindows } from '../shared/quota.ts'

export type Reading = {
  windows: QuotaWindow[]
  plan?: string
  updatedAt?: number
  error?: string
  blockedUntil?: number
}

const quota = z.object({
  used_percent: z.number().finite(),
  limit_window_seconds: z.number().positive(),
  reset_at: z.number().positive().nullish(),
})
const usage = z.object({
  plan_type: z.string().optional(),
  rate_limit: z.object({primary_window: quota.nullish(), secondary_window: quota.nullish()}),
})

export function parseUsage(raw: unknown, fallbackPlan?:string): Reading {
  const data = usage.parse(raw)
  const plan = data.plan_type?.trim() || fallbackPlan
  const limits = data.rate_limit
  const windows = quotaWindows(plan,[limits.primary_window, limits.secondary_window].flatMap(w => w ? [{
    minutes: Math.round(w.limit_window_seconds / 60),
    used: Math.min(100, Math.max(0, w.used_percent)),
    resetAt: w.reset_at ? w.reset_at * 1000 : null,
  }] : []))
  if (!windows.length) throw new Error(message('noWindows'))
  return {windows, plan, updatedAt: Date.now()}
}

export function authHeaders(login: Credential): Record<string, string> {
  if (!login.accessToken || login.disabled) throw new Error(message('notReady'))
  return {
    Authorization: 'Bearer ' + login.accessToken,
    ...(login.kind === 'chatgpt' && login.workspaceId ? {'ChatGPT-Account-Id': login.workspaceId} : {}),
  }
}

export async function lookup(login: Credential, send = viaProxy) {
  if (login.kind !== 'chatgpt') throw new Error(message('unsupported'))
  const response = await send({
    host: 'chatgpt.com', path: '/backend-api/wham/usage',
    headers: {...authHeaders(login), Accept: 'application/json', 'User-Agent': 'Codex-Console'},
    signal: AbortSignal.timeout(15000),
  })
  if (response.statusCode !== 200) {
    response.destroy()
    return response.statusCode ?? 500
  }
  return parseUsage(JSON.parse((await readBody(response, 1024 * 1024)).toString('utf8')),login.plan)
}
