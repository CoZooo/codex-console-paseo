import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import * as zlib from 'node:zlib'
import type { Identity } from '../../shared/types.ts'
import { quotaWindows } from '../../shared/quota.ts'
import { object, str, type Json } from '../accounts/auth.ts'
import { opaqueId } from '../accounts/identity.ts'
import type { Evidence, Point, Usage } from './types.ts'

const week = 7 * 86_400_000
const lineLimit = 2 * 1024 * 1024
type File = { path: string; thread: string; ino: number; size: number; mtime: number }
type Scan = Evidence & {
  file: File; offset: number; owner?: string; discarded?: boolean
  turn?: string; verified?: string
}
const scans = new Map<string, Scan>()
const pending = new Map<string, Promise<Scan | undefined>>()

function scope(account: unknown, user: unknown) {
  if (typeof account === 'string' && account.trim() && typeof user === 'string' && user.trim()) {
    return opaqueId(account, user)
  }
}

function accountMap(identities: Identity[]) {
  const owners = new Map<string, string>()
  for (const { id, credentials } of identities) {
    for (const c of credentials) {
      if (c.source !== 'codex' || c.kind !== 'chatgpt' || c.disabled) continue
      const key = scope(c.workspaceId, c.chatgptUserId)
      if (key) owners.set(key, owners.has(key) && owners.get(key) !== id ? '' : id)
    }
  }
  return owners
}

function tokenCount(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : NaN
}

function usage(p: Json, at: number, id: string): Usage | undefined {
  const requestId = str(p.response_id)
  const model = str(p.model)
  if (!requestId || !/^[\w.-]{1,256}$/.test(requestId) || !model || !/^[\w.-]{1,128}$/.test(model)) return
  const data = object(p.usage)
  const input = tokenCount(data.input_tokens)
  const output = tokenCount(data.output_tokens)
  const cached = tokenCount(data.cached_input_tokens ?? 0)
  if (!Number.isSafeInteger(input + output) || input + output === 0 || !(cached <= input)) return
  return { id, at, requestId, model, input, output, cached }
}

function limits(source: Json, at: number, id: string): Point[] {
  if (source.limit_id != null && source.limit_id !== 'codex') return []
  const plan = typeof source.plan_type === 'string' && /^[a-z0-9_-]{1,48}$/i.test(source.plan_type)
    ? source.plan_type.toLowerCase() : undefined
  const points: Point[] = []
  for (const w of [object(source.primary), object(source.secondary)]) {
    const minutes = w.window_minutes
    const used = w.used_percent
    const resetAt = tokenCount(w.resets_at) * 1000
    if ((minutes === 300 || minutes === 10080) && typeof used === 'number' && used >= 0 && used <= 100 &&
      resetAt > at && resetAt - at <= minutes * 60_000 + 1000) points.push({ id, at, resetAt, used, minutes, ...(plan ? {plan} : {}) })
  }
  return quotaWindows(plan,points)
}

function consume(scan: Scan, line: Buffer, from: number) {
  const prefix = line.toString('utf8', 0, 512)
  const tags = prefix.matchAll(/"type"\s*:\s*"([^"]+)"/g)
  const tag = tags.next().value?.[1]
  if (!tag || !['session_meta', 'event_msg', 'turn_context', 'token_usage_record'].includes(tag)) return
  if (tag === 'event_msg' && !/^(?:token_count|thread_settings_applied|(?:task|turn)_(?:started|complete)|turn_aborted)$/.test(tags.next().value?.[1] ?? '')) return
  let row: Json
  try {
    row = object(JSON.parse(line.toString('utf8')))
  } catch {
    scan.discarded = true
    return
  }
  const p = object(row.payload)
  if (row.type === 'session_meta') {
    const owner = scope(p.creator_account_id, p.creator_user_id)
    if (!owner || p.id !== scan.file.thread || p.model_provider !== 'openai' || scan.owner && scan.owner !== owner) {
      scan.discarded = true
    }
    scan.owner = owner
    scan.turn = scan.verified = undefined
    return
  }
  if (!scan.owner || (p.thread_id && p.thread_id !== scan.file.thread)) return
  const at = Date.parse(str(row.timestamp) ?? '')
  const event = row.type === 'event_msg' ? p.type : row.type
  const rate = event === 'token_count' ? object(p.rate_limits) : {}
  const turn = str(p.turn_id)
  if (event === 'task_started' || event === 'turn_started' || (turn && turn !== scan.turn) ||
      (event === 'turn_context' && !turn)) {
    scan.turn = turn
    scan.verified = undefined
  }
  if (event === 'task_complete' || event === 'turn_complete' || event === 'turn_aborted') {
    scan.turn = scan.verified = undefined
    return
  }
  // 创建者在恢复会话后不会更新，必须再取得本轮的账号和工作区凭据。
  for (const fields of [p, rate, object(p.thread_settings)]) {
    if ([fields.model_provider, fields.model_provider_id].some(value => value != null && value !== 'openai')) {
      scan.discarded = true
    }
    const account = fields.chatgpt_account_id ?? fields.account_id
    const user = fields.chatgpt_user_id ?? fields.user_id
    if (account == null && user == null) continue
    if ((fields.account_id != null && fields.account_id !== account) || (fields.user_id != null && fields.user_id !== user)
      || scope(account, user) !== scan.owner) scan.discarded = true
    else if (scan.turn) scan.verified = scan.turn
  }
  if (scan.discarded || !scan.verified || scan.verified !== (turn ?? scan.turn) || !(at >= from)) return
  if (event === 'token_usage_record' && p.thread_id === scan.file.thread && turn) {
    const request = usage(p, at, scan.owner)
    if (request) scan.requests.push(request)
  } else if (event === 'token_count') {
    scan.points.push(...limits(rate, at, scan.owner))
  }
}

async function lines(chunks: AsyncIterable<Buffer>, scan: Scan, from: number) {
  let offset = scan.offset
  let size = 0
  let tail: Buffer[] = []
  for await (const chunk of chunks) {
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start)
      const part = chunk.subarray(start, end < 0 ? chunk.length : end)
      size += part.length
      if (end < 0) {
        if (size <= lineLimit) tail.push(part)
        break
      }
      if (size <= lineLimit) consume(scan, tail.length ? Buffer.concat([...tail, part]) : part, from)
      if (scan.discarded) return
      size = 0
      tail = []
      start = end + 1
      scan.offset = offset + start
    }
    offset += chunk.length
  }
}

async function load(file: File, from: number): Promise<Scan> {
  const old = scans.get(file.path)
  const compressed = file.path.endsWith('.zst')
  const same = old && old.file.ino === file.ino && old.file.mtime <= file.mtime
  if (same && old.file.size === file.size && old.file.mtime === file.mtime) return old
  if (same && old.discarded && old.file.size < file.size && !compressed) return old
  const scan: Scan = same && old.file.size < file.size && !compressed
    ? { ...old, file, requests: old.requests.filter(r => r.at >= from), points: old.points.filter(p => p.at >= from) }
    : { file, offset: 0, points: [], requests: [] }
  const handle = await open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stream = handle.createReadStream({ start: scan.offset, end: file.size - 1, autoClose: false })
    if (compressed) await pipeline(stream, zlib.createZstdDecompress(), chunks => lines(chunks, scan, from))
    else await lines(stream, scan, from)
  } finally {
    await handle.close()
  }
  scans.set(file.path, scan)
  return scan
}

async function recent(dir: string, from: number, files: File[], prefix = '') {
  if (!prefix && !(await lstat(dir).catch(() => undefined))?.isDirectory()) return
  const first = new Date(from - 86_400_000).toISOString().slice(0, 10)
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name)
    if (entry.isDirectory() && prefix.length < 10 && /^\d{2,4}$/.test(entry.name)) {
      const date = prefix ? prefix + '-' + entry.name : entry.name
      if (date >= first.slice(0, date.length)) await recent(path, from, files, date)
      continue
    }
    const match = /^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-([\w-]{1,100})\.jsonl(?:\.zst)?$/.exec(entry.name)
    if (!entry.isFile() || !match) continue
    const info = await lstat(path).catch(() => undefined)
    if (info?.isFile() && info.size && info.mtimeMs >= from) {
      files.push({ path, thread: match[1].split('_')[0], ino: info.ino, size: info.size, mtime: info.mtimeMs })
    }
  }
}

export async function nativeHistory(identities: Identity[], now: number,
  root = process.env.CODEX_HOME || join(homedir(), '.codex')): Promise<Evidence> {
  const owners = accountMap(identities)
  if (![...owners.values()].some(Boolean)) return { points: [], requests: [] }
  const from = now - week
  const files: File[] = []
  await Promise.all([recent(join(root, 'sessions'), from, files), recent(join(root, 'archived_sessions'), from, files)])
  for (const [path, scan] of scans) if (scan.file.mtime < from) scans.delete(path)
  const threads = new Map<string, Scan | null>()
  for (const file of files) {
    const active = pending.get(file.path) ?? load(file, from).catch(() => undefined).finally(() => pending.delete(file.path))
    pending.set(file.path, active)
    const scan = await active
    const prev = threads.get(file.thread)
    if (!scan || scan.discarded || prev === null || prev && prev.owner !== scan.owner) threads.set(file.thread, null)
    else if (!prev || prev.file.mtime < file.mtime) threads.set(file.thread, scan)
  }
  const requests = new Map<string, Usage | null>()
  const points = new Map<string, Point | null>()
  for (const scan of threads.values()) {
    const id = scan?.owner && owners.get(scan.owner)
    if (!id || !scan) continue
    for (const r of scan.requests) {
      if (r.at < from || r.at > now) continue
      const old = requests.get(r.requestId)
      if (old === null) continue
      if (old && (old.id !== id || old.model !== r.model || old.input !== r.input || old.output !== r.output || old.cached !== r.cached)) {
        requests.set(r.requestId, null)
      } else if (!old || old.at > r.at) requests.set(r.requestId, { ...r, id })
    }
    for (const p of scan.points) {
      if (p.at < from || p.at > now || p.resetAt <= now) continue
      const key = id + ':' + p.at + ':' + p.minutes
      const old = points.get(key)
      if (old === null) continue
      points.set(key, old && (old.used !== p.used || old.resetAt !== p.resetAt) ? null : { ...p, id })
    }
  }
  return {
    requests: [...requests.values()].filter((r): r is Usage => !!r).sort((a, b) => a.at - b.at),
    points: [...points.values()].filter((p): p is Point => !!p).sort((a, b) => a.at - b.at),
  }
}
