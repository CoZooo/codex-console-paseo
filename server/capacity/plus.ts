import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import type { Identity } from '../../shared/types.ts'
import { object, rows, str } from '../accounts/auth.ts'
import { localDay } from '../stats/rollout.ts'
import type { Evidence, Point, Usage } from './types.ts'

export const week = 7 * 86400000

export function fingerprint(salt:Uint8Array, scope:string) {
  const hash = createHash('sha256')
  for (const part of [salt,Buffer.from('official'),Buffer.from(scope)]) {
    const size = Buffer.alloc(8)
    size.writeBigUInt64LE(BigInt(part.byteLength))
    hash.update(size)
    hash.update(part)
  }
  return hash.digest()
}

function unique(map:Map<string,string>, key:string, id:string) {
  map.set(key, map.has(key) && map.get(key) !== id ? '' : id)
}

export function observations(root:string, scopes:Map<string,string>, now:number) {
  const points:Point[] = []
  const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite') | undefined
  if (!sqlite || !scopes.size) return points
  const db = new sqlite.DatabaseSync(join(root,'gateway-quota-history.sqlite3'),{readOnly:true})
  try {
    const salt = db.prepare('SELECT salt FROM history_meta WHERE id=1').get()?.salt
    if (!(salt instanceof Uint8Array)) return []
    const query = db.prepare('SELECT minutes,observed,reset,used FROM history_points WHERE scope=? AND observed BETWEEN ? AND ? AND reset>?')
    for (const [scope,id] of scopes) {
      if (!id) continue
      for (const row of query.all(fingerprint(salt,scope),now-4*week,now,now-3*week)) {
        const minutes = Number(row.minutes)
        const used = Number(row.used)
        if ((minutes === 300 || minutes === 10080) && used >= 0 && used <= 100) {
          points.push({id,minutes,used,at:Number(row.observed),resetAt:Number(row.reset)})
        }
      }
    }
  } finally { db.close() }
  return points
}

function loginEmail(label:unknown) {
  const emails = str(label)?.toLowerCase().split(/[\s·,，()（）<>]+/).filter(part=>part.includes('@'))
  return emails?.length === 1 ? emails[0] : ''
}

async function dailyLogins(root:string) {
  const labels = new Map<string,string>()
  const file = await open(join(root,'gateway-usage.json'),constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024) return labels
    const data = object(JSON.parse(await file.readFile('utf8')))
    for (const [date,entries] of Object.entries(object(data.days))) {
      for (const row of rows(entries)) {
        const route = str(row.providerId)
        if (row.agent === 'codex' && route) unique(labels,date + ':' + route,loginEmail(row.provider))
      }
    }
    return labels
  } finally { await file.close() }
}

async function requests(root:string, routes:Map<string,string>, owners:Map<string,string>, now:number) {
  const daily = await dailyLogins(root).catch(()=>new Map<string,string>())
  const file = await open(join(root,'request-log.jsonl'),constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  const result:Usage[] = []
  try {
    const stat = await file.stat()
    if (!stat.isFile()) return result
    const size = stat.size
    const start = Math.max(0,size - 32 * 1024 * 1024)
    const log = file.readLines({start,autoClose:false})
    for await (const line of log) {
      if (!line.includes('"usage"') || line.length > 1024*1024) continue
      try {
        const row = JSON.parse(line)
        const email = routes.get(row.relayId)
        const id = email && owners.get(email)
        const at = row.timestampMs
        const u = row.usage
        if (!id || row.success !== true || !u || !Number.isSafeInteger(at) || !(at > now-4*week && at <= now)) continue
        // 供应商 ID 会被复用。逐条核对当时的登录，日汇总仅用于排除冲突。
        const day = daily.get(localDay(at) + ':' + row.relayId)
        if (loginEmail(row.relayName)!==email || day!==undefined && day!==email) continue
        const input = u.inputTokens ?? 0, output = u.outputTokens ?? 0
        if (![input,output].every(n => Number.isSafeInteger(n) && n >= 0) || input + output === 0) continue
        if (!row.finalResponseId && !row.id) continue
        result.push({
          id, at, startedAt:row.startedAtMs, requestId:row.finalResponseId || 'plus:' + row.id, model:row.upstreamModel || row.model || '',
          relay:createHash('sha256').update(row.relayId).digest('hex'),
          input,output,cached:Math.min(input, Math.max(0, Number(u.cachedTokens) || 0)),
        })
      } catch { continue }
    }
  } finally { await file.close() }
  return result
}

export async function plusHistory(identities:Identity[],now:number,
    root = process.env.CODEX_PLUS_STATE_DIR || join(homedir(),'.codex-session-delete')):Promise<Evidence> {
  const scopes = new Map<string,string>()
  const routes = new Map<string,string>()
  const owners = new Map<string,string>()
  for (const {id,credentials} of identities) {
    for (const c of credentials) {
      if (c.kind !== 'chatgpt' || c.disabled) continue
      const email = c.email?.trim().toLowerCase()
      if (email) unique(owners,email,id)
      if (c.source !== 'codex-plus' || !c.scope) continue
      unique(scopes,c.scope,id)
      for (const ref of c.gatewayIds ?? []) unique(routes,ref,email ?? '')
    }
  }
  if (!scopes.size) return {points:[],requests:[]}
  let points:Point[] = []
  try { points = observations(root,scopes,now) } catch {}
  const calls = routes.size ? await requests(root,routes,owners,now).catch(() => []) : []
  return {points,requests:calls}
}
