import type { Credential, QuotaWindow } from '../../shared/types.ts'
import { quotaWindows } from '../../shared/quota.ts'
import { object, rows, sameLogin, str, subscription, type Json } from './auth.ts'
import { opaqueId } from './identity.ts'

function windows(record: Json, now: number): QuotaWindow[] {
  const quota = object(record.quota)
  if (quota.provider !== 'codex' || quota.error) return []
  const spans = rows(record.spans)
  return rows(quota.windows).flatMap((window, index) => {
    const span = spans[index]
    const raw = span?.span
    const used = window.used
    if (window.aside || window.text || window.unlimited || span?.model || span?.aside || window.notReadSince) return []
    if (typeof used !== 'number' || used < 0 || used > 100 || typeof raw !== 'number') return []
    const minutes = Math.round(raw / 60_000_000_000)
    const resetAt = Date.parse(str(window.resetsAt) ?? '')
    return minutes > 0 && resetAt > now ? [{ minutes, used, resetAt }] : []
  })
}

export function magpie(logins: Json[], quotas: Json, providers: Json[], now: number, current?: Credential): Credential[] {
  const codex = providers.find(provider => provider.id === 'codex')
  if (codex?.hidden || codex?.off) return []
  const entries = logins.filter(entry => entry.agent === 'codex')
  const names = new Map<string, number>()
  for (const entry of entries) {
    const name = str(entry.user)?.toLowerCase()
    if (name) names.set(name, (names.get(name) ?? 0) + 1)
  }
  return entries.flatMap(entry => {
    if (entry.hidden || entry.paused || entry.lapsed || Date.parse(str(entry.offUntil) ?? '') > now) return []
    const id = str(entry.id)
    const user = str(entry.user)
    const login = subscription(object(entry.auth), 'magpie', id ?? user ?? '')
    if (!login) return []
    if (entry.on !== true && !sameLogin(login, current)) return []
    if (id) login.gatewayIds = [id]
    if (user) login.fingerprintPin = opaqueId('magpie','codex',user)
    login.plan ??= str(entry.plan)
    if (!login.email || !user?.includes(login.email)) login.label ??= user
    const key = user?.toLowerCase()
    const pin = id ? 'codex/' + id : undefined
    const legacy = key ? quotas['codex/' + key] : undefined
    const record = object((pin && quotas[pin]) ?? legacy)
    const q = object(record.quota)
    const exact = pin && (q.pin === pin || quotas[pin] === record)
    const unique = key && names.get(key) === 1 && (!q.user || str(q.user)?.toLowerCase() === key)
    if (!q.from && !q.gatewayKey && (!q.pin || q.pin === pin) && (exact || unique)) {
      login.windows = quotaWindows(login.plan,windows(record, now))
      const readAt = Date.parse(str(q.readAt) ?? str(record.at) ?? '')
      if (login.windows.length && Number.isFinite(readAt)) login.quotaAt = readAt
    }
    return [login]
  })
}
