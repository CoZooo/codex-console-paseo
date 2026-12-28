import type { Credential } from '../../shared/types.ts'
import { object, rows, str, subscription, type Json } from './auth.ts'

export function codexPlus(settings: Json, gateway: Json, issues: Set<string>): Credential[] {
  const profiles = rows(settings.relayProfiles)
  const links = new Map<string, Json>()
  const providerIds = new Set<string>()
  const credentials: Credential[] = []
  const pool = object(object(gateway.bindings).codex).poolExclude
  const excluded = new Set(Array.isArray(pool) ? pool.filter(v => typeof v === 'string') : [])
  const inactive = (entry: Json) => entry.hidden || entry.disabled || entry.enabled === false

  function addProvider(relay: Json, provider: Json, id: string) {
    if (!id || provider.owner === 'claude' || inactive(provider) || inactive(object(provider.relay)) ||
        inactive(relay) || relay.relayMode !== 'official' ||
        relay.officialMixApiKey || (relay.protocol && relay.protocol !== 'responses') ||
        str(relay.officialAccountRef) || relay.noAuth || str(relay.apiKey) || rows(relay.apiKeys).length) return
    const options = object(object(provider.credentials).settings)
    for (const account of [relay, ...rows(relay.accounts)]) {
      const extra = account === relay ? undefined : str(account.id)
      if ((account !== relay && !extra) || inactive(account) || inactive(object(options[extra ?? 'official']))) continue
      const contents = str(account.authContents)
      if (!contents) continue
      let auth: Json
      try {
        auth = object(JSON.parse(contents))
      } catch {
        issues.add('badLogin')
        continue
      }
      const ref = extra ? id + '~' + extra : id
      const login = subscription(auth, 'codex-plus', ref)
      if (!login) continue
      login.gatewayIds = [ref]
      // 移出供应商池的登录仍可用于历史归属，显示偏好在合并同一账号后判断。
      const linked = str(provider.linkedCodexRelay)
      if (excluded.has(id) || excluded.has(ref) || (linked && excluded.has(linked))) login.poolExcluded = true
      const label = str(account.name) ?? str(relay.name)
      if (!login.email || !label?.includes(login.email)) login.label ??= label
      credentials.push(login)
    }
  }

  for (const provider of rows(gateway.providers)) {
    const providerId = str(object(provider.relay).id)
    if (providerId) providerIds.add(providerId)
    const linked = str(provider.linkedCodexRelay)
    if (linked) links.set(linked, provider)
    else {
      const relay = object(provider.relay)
      addProvider(relay, provider, str(relay.id) ?? '')
    }
  }
  for (const profile of profiles) {
    const id = str(profile.id)
    if (!id) continue
    const provider = links.get(id)
    if (!provider && (providerIds.has(id) || !(settings.relayProfilesEnabled === true && settings.activeRelayId === id))) continue
    addProvider(profile, provider ?? {}, str(object(provider?.relay).id) ?? id)
  }
  return credentials
}
