import { createHash } from 'node:crypto'
import type { Credential, Identity } from '../../shared/types.ts'

export function opaqueId(...parts: (string | undefined)[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function emailScope(login: Credential): string | undefined {
  if (login.kind === 'chatgpt' && login.workspaceId && login.email) {
    return opaqueId('email', login.workspaceId, login.email.trim().toLowerCase())
  }
}

function accountScope(login: Credential): string | undefined {
  if (login.kind === 'chatgpt' && login.userId && login.workspaceId) {
    return opaqueId('chatgpt', login.userId, login.workspaceId)
  }
}

export function groupAccounts(credentials: Credential[]): Identity[] {
  const byEmail = new Map<string, string | null>()
  for (const login of credentials) {
    const email = emailScope(login)
    const scope = accountScope(login)
    if (!email || !scope) continue
    byEmail.set(email, byEmail.has(email) && byEmail.get(email) !== scope ? null : scope)
  }

  const groups = new Map<string, Identity>()
  for (const login of credentials) {
    const email = emailScope(login)
    const fallback = email && (byEmail.has(email) ? byEmail.get(email) : email)
    const id = accountScope(login) || fallback || (login.accessToken
      ? opaqueId(login.kind, login.baseUrl, login.workspaceId, login.userId, login.accessToken)
      : opaqueId('ref', login.kind, login.kind === 'api-key' ? undefined : login.source, login.ref))
    const group = groups.get(id)
    if (group) group.credentials.push(login)
    else groups.set(id, { id, credentials: [login] })
  }
  return [...groups.values()]
}
