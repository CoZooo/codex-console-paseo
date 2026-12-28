import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { Credential } from '../../shared/types.ts'
import { object, rows, str, subscription } from './auth.ts'
import { codexPlus } from './codex-plus.ts'
import { magpie } from './magpie.ts'

export { groupAccounts } from './identity.ts'

type DiscoveryOptions = {
  env?: NodeJS.ProcessEnv
  home?: string
  now?: number
  read?: (path: string) => Promise<string>
}

export async function discover(options: DiscoveryOptions = {}): Promise<{ credentials: Credential[]; issues: string[] }> {
  const home = options.home ?? homedir()
  const env = options.env ?? process.env
  const now = options.now ?? Date.now()
  const read = options.read ?? ((path: string) => readFile(path, 'utf8'))
  const issues = new Set<string>()
  const native = str(env.CODEX_HOME) ?? join(home, '.codex')
  const state = str(env.CODEX_PLUS_STATE_DIR)
  const plus = state ?? join(home, '.codex-session-delete')
  const xdg = str(env.XDG_CONFIG_HOME)
  const directory = join(xdg && isAbsolute(xdg) ? xdg : join(home, '.config'), 'magpie')

  async function textFile(path: string, name: string): Promise<string | undefined> {
    try {
      return await read(path)
    } catch (error) {
      if (object(error).code === 'ENOENT') return ''
      issues.add('readFile:' + name)
    }
  }

  async function jsonFile(path: string, name: string, array = false): Promise<unknown> {
    const body = await textFile(path, name)
    if (!body) return
    try {
      const data: unknown = JSON.parse(body)
      if (data && typeof data === 'object' && Array.isArray(data) === array) return data
    } catch {
      issues.add('invalidFile:' + name)
      return
    }
    issues.add('invalidFile:' + name)
  }

  async function settingsFile() {
    const pointer = state ? undefined : str(await textFile(join(home, 'settings.path'), 'Codex++'))
    const path = pointer && isAbsolute(pointer) ? pointer : join(plus, 'settings.json')
    return jsonFile(path, 'Codex++')
  }

  const [auth, gateway, settings, logins, quotas, providers] = await Promise.all([
    jsonFile(join(native, 'auth.json'), 'Codex'),
    jsonFile(join(plus, 'gateway.json'), 'Codex++'),
    settingsFile(),
    jsonFile(join(directory, 'logins.json'), 'Magpie', true),
    jsonFile(join(directory, 'quotas.json'), 'Magpie'),
    jsonFile(join(directory, 'providers.json'), 'Magpie'),
  ])
  const current = subscription(object(auth), 'codex', 'active')
  if (current) current.current=true
  const saved = rows(object(auth).other_sessions).map(record => subscription(record, 'codex', 'saved'))
  const credentials = [
    current, ...saved,
    ...codexPlus(object(settings), object(gateway), issues),
    ...magpie(rows(logins), object(quotas), rows(object(providers).providers), now, current),
  ].filter((login): login is Credential => !!login?.accessToken && !login.disabled &&
    (!login.expiresAt || login.expiresAt > now))
  return { credentials, issues: [...issues] }
}
