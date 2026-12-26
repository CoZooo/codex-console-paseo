import type { Credential, Source } from '../../shared/types.ts'
import { opaqueId } from './identity.ts'

export type Json = Record<string, unknown>

export function object(value: unknown): Json {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {}
}

export function rows(value: unknown): Json[] {
  return Array.isArray(value) ? value.map(object) : []
}

export function str(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined
}

function claims(token: string | undefined): Json {
  const body = token?.split('.', 3)[1]
  if (!body || body.length > 128 * 1024) return {}
  try {
    return object(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')))
  } catch {
    return {}
  }
}

export function subscription(auth: Json, source: Source, locator: string): Credential | undefined {
  if (auth.codex_plus_account || (auth.auth_mode && auth.auth_mode !== 'chatgpt')) return
  const tokens = object(auth.tokens)
  const accessToken = str(tokens.access_token)
  const id = claims(str(tokens.id_token))
  const access = claims(accessToken)
  const user = object(id['https://api.openai.com/auth'])
  const grant = object(access['https://api.openai.com/auth'])
  const workspaceId = str(tokens.account_id) ?? str(user.chatgpt_account_id) ?? str(grant.chatgpt_account_id)
  if ([workspaceId, grant.chatgpt_account_id, user.chatgpt_account_id].includes('acc-local')) return
  if (!accessToken) return
  for (const issuer of [str(id.iss), str(access.iss)]) {
    if (issuer && issuer.replace(/\/$/, '') !== 'https://auth.openai.com') return
  }
  const chatgptUserId = str(user.chatgpt_user_id) ?? str(grant.chatgpt_user_id)
  const userId = str(id.sub) ?? str(access.sub) ?? chatgptUserId
  const issuer = str(id.iss) ?? str(access.iss) ?? 'https://auth.openai.com'
  const scope = userId && workspaceId ? [issuer, userId, workspaceId].join('|') : undefined
  const email = str(object(access['https://api.openai.com/profile']).email) ?? str(id.email) ?? str(access.email)
  const session = rows(object(auth.session).workspaces).find(w => w.account_id === workspaceId)
  const mismatch = !!(grant.chatgpt_account_id && grant.chatgpt_account_id !== workspaceId)
  const disabled = mismatch || session?.is_deactivated === true || session?.can_access_with_session === false
  return {
    source,
    ref: opaqueId(source, locator, workspaceId, userId ?? email),
    kind: 'chatgpt',
    email,
    label: str(session?.name),
    userId,
    chatgptUserId,
    scope,
    workspaceId,
    plan: str(grant.chatgpt_plan_type) ?? str(user.chatgpt_plan_type),
    accessToken: disabled ? undefined : accessToken,
    expiresAt: typeof access.exp === 'number' && Number.isFinite(access.exp) ? Math.max(1, access.exp * 1000) : undefined,
    disabled,
  }
}

export function sameLogin(a: Credential, b?: Credential): boolean {
  if (!b) return false
  if (a.workspaceId !== b.workspaceId) return false
  if (a.userId && b.userId) return !!a.workspaceId && a.userId === b.userId
  return !!a.accessToken && a.accessToken === b.accessToken
}
