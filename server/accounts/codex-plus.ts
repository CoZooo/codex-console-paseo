import type { Credential } from '../../shared/types.ts'
import { object, rows, str, subscription, type Json } from './auth.ts'

export function codexPlus(settings: Json, gateway: Json, issues: Set<string>): Credential[] {
  const profiles = rows(settings.relayProfiles)
  const links = new Map<string, Json>()
  const credentials: Credential[] = []

  function addProvider(relay: Json, provider: Json, id: string) {
    if (!id || provider.owner === 'claude' || provider.hidden || provider.enabled === false ||
        relay.hidden || relay.enabled === false || relay.relayMode !== 'official' ||
        relay.officialMixApiKey || (relay.protocol && relay.protocol !== 'responses') ||
        str(relay.officialAccountRef) || relay.noAuth || str(relay.apiKey) || rows(relay.apiKeys).length) return
    const options = object(object(provider.credentials).settings)
    for (const account of [relay, ...rows(relay.accounts)]) {
      const extra = account === relay ? undefined : str(account.id)
      if ((account !== relay && !extra) || account.hidden || account.disabled || account.enabled === false ||
          object(options[extra ?? 'official']).disabled) continue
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
      const label = str(account.name) ?? str(relay.name)
      if (!login.email || !label?.includes(login.email)) login.label ??= label
      credentials.push(login)
    }
  }

  for (const provider of rows(gateway.providers)) {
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
    if (!provider && !(settings.relayProfilesEnabled === true && settings.activeRelayId === id)) continue
    addProvider(profile, provider ?? {}, str(object(provider?.relay).id) ?? id)
  }
  return credentials
}
