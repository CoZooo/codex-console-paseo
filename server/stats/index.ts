import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import * as zlib from 'node:zlib'
import { consolidatePrices, estimate, pricingKey, reportModel } from '../../shared/pricing.ts'
import type { Price, SessionDetail, SessionStat, UsageStats } from '../../shared/types.ts'
import type { UsageRange } from '../../shared/usageRange.ts'
import { measured, readGatewayTimings, type Timings } from './timings.ts'
import { add, type Bucket, localDay, Rollout, zero } from './rollout.ts'

type File = { path: string; threadId: string; size: number; mtime: number; inode: number }
type Progress = { file: File; offset: number; rollout: Rollout; seen: number }
const cache = new Map<string, Progress>()
const pending = new Map<string, Promise<Rollout | undefined>>()
const maxLine = 2 * 1024 * 1024

async function walk(path: string, files: Map<string, string>, depth = 0) {
  if (depth === 0 && !(await lstat(path).catch(() => null))?.isDirectory()) return
  for (const entry of await readdir(path, { withFileTypes: true }).catch(() => [])) {
    if (entry.isDirectory() && depth < 3 && /^\d{2,4}$/.test(entry.name)) {
      await walk(join(path, entry.name), files, depth + 1)
    } else if (entry.isFile()) {
      const match = /^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-([a-zA-Z0-9-]{1,100})(?:_[\w-]+)?\.jsonl(?:\.zst)?$/.exec(entry.name)
      if (match) files.set(join(path, entry.name), match[1])
    }
  }
}

async function parallel<T>(items: T[], concurrency: number, work: (item: T) => Promise<void>) {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(items.length, concurrency) }, async () => {
    while (next < items.length) await work(items[next++])
  }))
}

async function discover(roots: string[]) {
  const entries = new Map<string, string>()
  await parallel(roots, 4, async root => {
    await walk(join(root, 'sessions'), entries)
    await walk(join(root, 'archived_sessions'), entries)
  })
  const files = new Map<string, File>()
  await parallel([...entries], 12, async ([path, id]) => {
    const stat = await lstat(path).catch(() => null)
    if (!stat?.isFile() || !stat.size) return
    const old = files.get(id)
    if (!old || stat.mtimeMs > old.mtime || (stat.mtimeMs === old.mtime && stat.size > old.size)) {
      files.set(id, { path, threadId: id, size: stat.size, mtime: stat.mtimeMs, inode: stat.ino })
    }
  })
  return files
}

async function consume(chunks: AsyncIterable<Buffer>, progress: Progress) {
  const tail: Buffer[] = []
  let length = 0
  let position = progress.offset
  for await (const chunk of chunks) {
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start)
      const part = chunk.subarray(start, end === -1 ? chunk.length : end)
      length += part.length
      if (end === -1) {
        if (length <= maxLine) tail.push(part)
        break
      }
      if (length <= maxLine) {
        progress.rollout.line(tail.length ? Buffer.concat([...tail, part]) : part)
      }
      tail.length = length = 0
      start = end + 1
      progress.offset = position + start
    }
    position += chunk.length
  }
  if (length <= maxLine && tail.length && progress.rollout.line(Buffer.concat(tail))) {
    progress.offset = position
  }
}

async function loadFile(file: File): Promise<Rollout | undefined> {
  const before = cache.get(file.path)
  const compressed = file.path.endsWith('.zst')
  const same = before && before.file.inode === file.inode && before.file.mtime <= file.mtime
  if (same && before.file.size === file.size && before.file.mtime === file.mtime) {
    before.seen = Date.now()
    return before.rollout
  }
  const progress: Progress = same && !compressed && before.file.size < file.size
    ? { ...before, file, seen: Date.now() }
    : { file, rollout: new Rollout(file.threadId), offset: 0, seen: Date.now() }
  const handle = await open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stream = handle.createReadStream({ start: progress.offset, end: file.size - 1, autoClose: false })
    if (compressed) {
      await pipeline(stream, zlib.createZstdDecompress(), chunks => consume(chunks, progress))
    } else {
      await consume(stream, progress)
    }
    cache.set(file.path, progress)
    return progress.rollout
  } finally {
    await handle.close()
  }
}

function readFile(file: File) {
  let reading = pending.get(file.path)
  if (!reading) {
    reading = loadFile(file).catch(() => {
      cache.delete(file.path)
      return undefined
    }).finally(() => pending.delete(file.path))
    pending.set(file.path, reading)
  }
  return reading
}

async function aggregate(roots: string[], now: number, horizon: number) {
  for (const [path, item] of cache) {
    if (now - item.seen > 10 * 60_000) cache.delete(path)
  }
  const from = new Date(now)
  from.setHours(0, 0, 0, 0)
  from.setDate(from.getDate() - horizon + 1)
  const days: string[] = []
  const providers = new Set<string>()
  const availableModels = new Set<string>()
  for (let date = new Date(from); date.getTime() <= now; date.setDate(date.getDate() + 1)) {
    days.push(localDay(date.getTime()))
  }
  const files = await discover(roots)
  const entries: { session: SessionStat; buckets: Bucket[]; rollout: Rollout }[] = []
  const seen = new Map<string, { threadId: string; row: Bucket }>()
  const conflicts = new Set<string>()
  await parallel([...files.values()].filter(file => file.mtime >= from.getTime()), 3, async file => {
    const stats = await readFile(file)
    if (!stats?.session.updatedAt) return
    const session = { ...stats.session, files: [...stats.session.files] }
    if (session.updatedAt < from.getTime()) return
    if (session.provider) providers.add(session.provider)
    const buckets: Bucket[] = []
    for (const bucket of stats.buckets()) {
      if (bucket.day < days[0] || bucket.day > days[days.length - 1]) continue
      if (bucket.provider) providers.add(bucket.provider)
      if (bucket.responseId) {
        const prior = seen.get(bucket.responseId)
        if (prior) conflicts.add(bucket.responseId)
        // 跨线程重放只保留最早的完整响应；同时写入时保留较大的用量，避免拼接两条记录。
        if (!prior || bucket.updatedAt < prior.row.updatedAt || (bucket.updatedAt === prior.row.updatedAt &&
          (bucket.input + bucket.output > prior.row.input + prior.row.output ||
            (bucket.input + bucket.output === prior.row.input + prior.row.output && session.threadId < prior.threadId)))) {
          seen.set(bucket.responseId, { threadId: session.threadId, row: bucket })
        }
      }
      availableModels.add(bucket.model)
      buckets.push(bucket)
    }
    entries.push({ session, buckets, rollout: stats })
  })
  if (conflicts.size) {
    for (const entry of entries) {
      entry.buckets = entry.buckets.filter(b => !b.responseId || seen.get(b.responseId)?.row === b)
    }
  }
  return {
    entries, files, days, conflicts,
    availableModels: [...availableModels].sort(),
    providers: [...providers].sort(),
  }
}

const summaries = new Map<string, { at: number; result: ReturnType<typeof aggregate> }>()

export function invalidateStats(through = Date.now()) {
  for (const [key, summary] of summaries) {
    if (summary.at <= through) summaries.delete(key)
  }
  readGatewayTimings.invalidate(through)
}

type Filters = {
  range?: UsageRange
  days?: number; provider?: string; model?: string; accountId?: string; weekly?: boolean
  scope?: 'main' | 'subagent'; sort?: 'recent' | 'tokens' | 'cost'
}
export function attributionDays({range,days}:Pick<Filters,'range'|'days'>,now=Date.now()) {
  return range ? (now-range.from>28*86400000 ? 365 : 28) : days
}
export type Attribution = Map<string, string> | {
  owners: Map<string, string>; resets?: Map<string, number>; hidden?: ReadonlySet<string>
}
const week = 7 * 86_400_000
const hashes = new WeakMap<Bucket, string>()
type Prices = Record<string, Price>
type Billing = Pick<UsageStats, 'cost' | 'unpricedTokens' | 'requests' | 'legacyTokens'>
type Series = Billing & { tokens: number }
type Bin = Series & { input: number; cached: number; output: number; latency: number; timed: number; emitted: number; duration: number }

function bin(): Bin {
  return { tokens: 0, requests: 0, input: 0, cached: 0, output: 0, latency: 0, timed: 0, emitted: 0, duration: 0 }
}

function addBin(target: Bin, b: Bucket, cost: number | undefined, timing: ReturnType<typeof measured>) {
  target.tokens += b.input + b.output
  target.input += b.input
  target.cached += b.cached
  target.output += b.output
  bill(target, b, cost)
  if (timing?.ttft) {
    target.latency += timing.ttft
    target.timed++
  }
  if (timing?.generationMs) {
    target.emitted += timing.visibleOnly ? b.output - b.reasoning : b.output
    target.duration += timing.generationMs
  }
}

function binView({ latency, timed, emitted, duration, ...counts }: Bin) {
  return { ...counts, ttft: timed ? latency / timed : undefined, speed: duration ? 1000 * emitted / duration : undefined }
}

export function estimateUsage(bucket: Pick<Bucket, 'model' | 'input' | 'cached' | 'output'>, prices: Prices) {
  if (bucket.model === 'unknown') return
  return estimate(bucket, prices)
}

function bill(item: Billing, bucket: Bucket, cost: number | undefined) {
  const tokens = bucket.input + bucket.output
  if (bucket.estimated) item.legacyTokens = (item.legacyTokens ?? 0) + tokens
  else item.requests = (item.requests ?? 0) + 1
  if (cost === undefined) item.unpricedTokens = (item.unpricedTokens ?? 0) + tokens
  else item.cost = (item.cost ?? 0) + cost
}

function accumulate<K>(map: Map<K, Series>, key: K, bucket: Bucket, cost: number | undefined) {
  const item = map.get(key) ?? { tokens: 0, requests: 0 }
  item.tokens += bucket.input + bucket.output
  bill(item, bucket, cost)
  map.set(key, item)
}

function customCalendar({ from, to, timeZone }: UsageRange, now: number) {
  const format = new Intl.DateTimeFormat('en', { timeZone, year:'numeric', month:'2-digit', day:'2-digit' })
  const dateAt = !timeZone || timeZone===Intl.DateTimeFormat().resolvedOptions().timeZone ? localDay : (at: number) => {
    const { year, month, day } = Object.fromEntries(format.formatToParts(at).map(p => [p.type, p.value]))
    return [year, month, day].join('-')
  }
  const midnight = (at: number) => Date.parse(dateAt(at) + 'T00:00:00Z')
  const start = midnight(from), end = midnight(to - 1), today = midnight(now)
  if (!(from < to && start >= today - 364 * 86_400_000 && end <= today)) throw new RangeError('range')
  const days: string[] = []
  for (let day = start; day <= end; day += 86_400_000) days.push(new Date(day).toISOString().slice(0, 10))
  return {days,dateAt}
}

export async function windowFor(roots: string[], filters: Filters, attribution?: Attribution) {
  const now = Date.now()
  const range = filters.range
  if (range && filters.weekly) throw new RangeError('range')
  const calendar = range && customCalendar(range, now)
  const owners = attribution instanceof Map ? attribution : attribution?.owners
  const resets = attribution instanceof Map ? undefined : attribution?.resets
  const hidden = attribution instanceof Map ? undefined : attribution?.hidden
  const starts = new Map<string, number>()
  if (filters.weekly) {
    for (const [id, reset] of resets ?? []) {
      if (!id || id === 'unknown' || hidden?.has(id) || (filters.accountId && filters.accountId !== id)) continue
      if (Number.isSafeInteger(reset) && reset > now && reset <= now + week) starts.set(id, reset - week)
    }
  }
  const directories = [...new Set(roots.map(root => resolve(root)))].sort()
  const length = filters.weekly ? 8 : Number.isInteger(filters.days) ? Math.min(365, Math.max(0, filters.days!)) : 30
  // 手机和主机的自然日可能不同，读取时给日期边界留出时差。
  const horizon = range ? (attributionDays(filters,now)===365 ? 367 : 30) : length > 30 ? 365 : 30
  const key = JSON.stringify([directories, horizon])
  for (const [id, summary] of summaries) {
    if (now - summary.at >= 10_000 || localDay(now) !== localDay(summary.at)) summaries.delete(id)
  }
  let summary = summaries.get(key)
  if (!summary) {
    summary = { at: now, result: aggregate(directories, now, horizon) }
    summaries.set(key, summary)
  }
  const data = await summary.result
  const since = length || range ? undefined : now - 24 * 3_600_000
  const earliest = range?.from ?? (filters.weekly ? Math.min(now, ...starts.values()) : since)
  const days = calendar?.days ?? (earliest === undefined ? data.days.slice(-length) : data.days.filter(day => day >= localDay(earliest)))
  const owner = (bucket: Bucket) => {
    const id = bucket.responseId
    if (!id || !owners?.size || bucket.conflict || data.conflicts.has(id)) return 'unknown'
    let hash = hashes.get(bucket)
    if (!hash) {
      hash = createHash('sha256').update(id).digest('hex')
      hashes.set(bucket, hash)
    }
    return owners.get(hash) || 'unknown'
  }
  const visible = (bucket: Bucket) => !hidden?.size || !hidden.has(owner(bucket))
  let entries=data.entries
  let {availableModels,providers}=data
  const mixedThreads=new Set<string>()
  if (hidden?.size) {
    // 按响应筛选，保留原始归属与共享缓存，以便重新显示时恢复同一份历史。
    const models=new Set<string>()
    const sources=new Set<string>()
    entries=[]
    for (const entry of data.entries) {
      const buckets=entry.buckets.filter(visible)
      const mixed=buckets.length!==entry.buckets.length
      if (mixed && !buckets.length) continue
      if (mixed) mixedThreads.add(entry.session.threadId)
      if (!mixed && entry.session.provider) sources.add(entry.session.provider)
      for (const bucket of buckets) {
        models.add(bucket.model)
        if (bucket.provider) sources.add(bucket.provider)
      }
      entries.push(mixed ? {...entry,buckets} : entry)
    }
    availableModels=[...models].sort()
    providers=[...sources].sort()
  }
  if (filters.scope) entries=entries.filter(({session})=>
    filters.scope==='subagent' ? !!session.parentId : !session.parentId)
  const owns = (bucket: Bucket) => {
    if (!filters.accountId && !filters.weekly) return true
    const id = owner(bucket)
    if (filters.accountId && filters.accountId !== id) return false
    return !filters.weekly || bucket.updatedAt >= (starts.get(id) ?? Infinity)
  }
  const inRange = (at: number) => at <= now && (range ? at >= range.from && at < range.to : earliest === undefined ? localDay(at) >= days[0] :
    filters.weekly ? at >= earliest : at > earliest)
  const modelFilter = filters.model && reportModel(filters.model)
  const accepts = (bucket: Bucket) => (!modelFilter || modelFilter === reportModel(bucket.model))
    && (!filters.provider || filters.provider === bucket.provider)
  const matches = (bucket: Bucket) => (range ? inRange(bucket.updatedAt) : bucket.day >= days[0] && bucket.updatedAt <= now
    && (since === undefined || bucket.updatedAt > since))
    && accepts(bucket) && owns(bucket)
  return { ...data, entries, availableModels, providers, mixedThreads, visible, days, matches, since, owns, inRange, now, starts, owner, accepts, earliest, calendar }
}

export async function readAudit(roots: string[], options: Filters & { threadId: string; offset?: number },
  overrides: Prices = {}, owners?: Attribution): Promise<SessionDetail> {
  const prices = consolidatePrices(overrides)
  const { entries, matches } = await windowFor(roots, options, owners)
  const buckets = entries.find(entry => entry.session.threadId === options.threadId)?.buckets ?? []
  const list = buckets.filter(matches).reverse().sort((a, b) => b.updatedAt - a.updatedAt)
  const start = Math.max(0, options.offset ?? 0)
  const items = list.slice(start, start + 20).map(bucket => {
    const { model, provider, input, cached, output, reasoning, estimated, updatedAt } = bucket
    return { model, provider, input, cached, output, reasoning, estimated, at: updatedAt, cost: estimateUsage(bucket, prices) }
  })
  return { total: list.length, items }
}

type ResponseUsage = Pick<Bucket, 'model' | 'input' | 'cached' | 'output' | 'weekly' | 'plan' | 'provider'> & { at: number; threadId: string }

export async function readResponseIndex(roots: string[], days: 7 | 28 | 365 = 7): Promise<Map<string, ResponseUsage | null>> {
  const { entries, conflicts } = await windowFor(roots, {days})
  const index = new Map<string, ResponseUsage | null>()
  const now = Date.now()
  const start = now - days * 86_400_000
  for (const { session, buckets } of entries) {
    const { threadId } = session
    for (const bucket of buckets) {
      const { responseId, model, input, cached, output, provider, updatedAt: at } = bucket
      if (!responseId || at <= start || at > now) continue
      const prior = index.get(responseId)
      if (prior === null) continue
      if (bucket.conflict || conflicts.has(responseId) || prior && (prior.threadId !== threadId || prior.provider !== provider || prior.at !== at || prior.model !== model
        || prior.input !== input || prior.cached !== cached || prior.output !== output)) {
        index.set(responseId, null)
      } else index.set(responseId, { threadId, at, model, input, cached, output, ...(provider ? {provider} : {}),
        ...(bucket.plan ? { plan:bucket.plan } : {}),
        ...(bucket.weekly && bucket.weekly.at <= now ? { weekly:bucket.weekly } : {}) })
    }
  }
  return index
}

function boundaries(days: string[], filters: Filters, earliest: number | undefined, now: number) {
  if (earliest !== undefined) {
    const span = now - earliest
    if (filters.range && span > week) return []
    const step = filters.weekly || filters.range ? [1, 5, 15, 60, 360].find(minutes => span <= minutes * 60_000 * 32)! : 60
    const width = step * 60_000
    return Array.from({length: Math.max(1, Math.ceil(span / width))}, (_, i) => earliest + i * width)
  }
  if (filters.days !== 7) return []
  const starts: number[] = []
  for (const day of days) {
    const [y, m, d] = day.split('-').map(Number)
    for (const hour of [0, 6, 12, 18]) {
      const at = new Date(y, m - 1, d, hour).getTime()
      if (at <= now) starts.push(at)
    }
  }
  return starts
}

type SessionFilters = Filters & {parentThread?:string;sessionOffset?:number;sessionSearch?:string}

export async function readStats(roots: string[], threadId?: string, filters: SessionFilters = {}, overrides: Prices = {},
  owners?: Attribution, timings?: Timings): Promise<UsageStats> {
  const prices = consolidatePrices(overrides)
  const { files, entries, days, availableModels, providers, mixedThreads, visible, matches, since, owns, now, starts, owner, accepts, earliest, conflicts, calendar, inRange } =
    await windowFor(roots, filters, owners)
  const weekly = filters.weekly ? {
    windows: [...starts].map(([accountId, start]) => ({ accountId, start, resetAt: start + week })),
    unassignedTokens: 0, missingWindowTokens: 0,
  } : undefined
  const daily = new Map(days.map(day => [day, bin()]))
  const end = filters.range ? Math.min(filters.range.to, now + 1) : now
  const bins = earliest !== undefined && end < earliest ? [] : boundaries(days, filters, earliest, end)
  const hourly = new Map(bins.map(at => [at, bin()]))
  const models = new Map<string, Series>()
  const perModel = new Map<string, ReturnType<typeof zero>>()
  const byProvider = new Map<string | undefined, Series>()
  const totals = { ...zero(), requests: 0 }
  const sessions: SessionStat[] = []
  const offset = filters.sessionOffset ?? 0
  const search = filters.sessionSearch?.trim().toLowerCase()
  for (const { session, buckets, rollout } of entries) {
    if (filters.parentThread && session.parentId !== filters.parentThread) continue
    const partial=mixedThreads.has(session.threadId)
    if (search && ![session.threadId,session.parentId,partial ? buckets.at(-1)?.model : session.model].some(field => field?.toLowerCase().includes(search))) continue
    const view = { ...session, requests: 0 }
    const compacted = new Set(rollout.compactions.map(c => c.responseId))
    let latest: Bucket | undefined
    for (const bucket of buckets) {
      if (weekly && bucket.updatedAt > now - week && bucket.updatedAt <= now && accepts(bucket)) {
        const id = owner(bucket)
        if (id === 'unknown' && (!filters.accountId || filters.accountId === 'unknown')) {
          weekly.unassignedTokens += bucket.input + bucket.output
        } else if (!starts.has(id) && (!filters.accountId || filters.accountId === id)) {
          weekly.missingWindowTokens += bucket.input + bucket.output
        }
      }
      if (!matches(bucket)) continue
      if (!latest || bucket.updatedAt >= latest.updatedAt) latest = bucket
      const cost = estimateUsage(bucket, prices)
      const timing = timings && bucket.responseId && !conflicts.has(bucket.responseId)
        ? measured(bucket, session.threadId, timings, compacted.has(bucket.responseId)) : undefined
      addBin(daily.get(calendar ? calendar.dateAt(bucket.updatedAt) : bucket.day)!, bucket, cost, timing)
      if (bins.length) {
        const instant = bucket.updatedAt - (since !== undefined ? 1 : 0)
        for (let i = bins.length - 1; i >= 0; i--) {
          if (instant < bins[i]) continue
          addBin(hourly.get(bins[i])!, bucket, cost, timing)
          break
        }
      }
      const model=reportModel(bucket.model)
      accumulate(models, model, bucket, cost)
      const counts = perModel.get(model) ?? zero()
      add(counts, bucket)
      perModel.set(model, counts)
      accumulate(byProvider, bucket.provider, bucket, cost)
      bill(view, bucket, cost)
      bill(totals, bucket, cost)
      add(view, bucket)
      add(totals, bucket)
    }
    if (!latest && (partial || calendar || weekly || filters.accountId || filters.model || filters.provider || !daily.has(localDay(session.updatedAt))
      || (since !== undefined && session.updatedAt <= since))) continue
    if (latest && (partial || calendar || weekly || filters.accountId || filters.model || filters.provider)) {
      const mixed = partial || calendar && (!inRange(session.updatedAt) || buckets.some(bucket=>!inRange(bucket.updatedAt)))
        || (weekly || filters.accountId) && buckets.some(bucket => !owns(bucket))
      if (mixed) view.files = []
      if (mixed || session.model !== latest.model || session.provider !== latest.provider) {
        delete view.contextSize
        delete view.contextUsed
        delete view.tokensPerSecond
      }
      view.model = latest.model
      view.provider = latest.provider
      view.updatedAt = latest.updatedAt
    }
    sessions.push(view)
  }
  const file = threadId && !calendar && days.length === 30 && !filters.scope && !filters.accountId && !filters.model && !filters.provider
    && !filters.parentThread && !search ? files.get(threadId) : undefined
  if (file && !sessions.some(s => s.threadId === threadId)) {
    const old = await readFile(file)
    if (old?.session.updatedAt && Array.from(old.buckets()).every(visible)) sessions.push({ ...old.session, files: [...old.session.files] })
  }
  const rank = (s: SessionStat) => threadId && s.threadId === threadId ? 0 : threadId && s.parentId === threadId ? 1 : 2
  sessions.sort((a, b) => {
    const delta = filters.sort === 'tokens' ? b.input + b.output - a.input - a.output :
      filters.sort === 'cost' ? (b.cost ?? -1) - (a.cost ?? -1) : rank(a) - rank(b)
    return delta || b.updatedAt - a.updatedAt || a.threadId.localeCompare(b.threadId)
  })
  return {
    ...totals, weekly, providers, availableModels:[...new Set(availableModels.map(reportModel))].sort(),
    sessionCount: sessions.length, sessions: sessions.slice(offset, offset + 50),
    prices: Object.fromEntries(availableModels.map(pricingKey).flatMap(key =>
      Object.hasOwn(prices, key) ? [[key, prices[key]]] : [])),
    daily: [...daily].map(([day, usage]) => ({ day, ...binView(usage) })),
    hourly: bins.length ? [...hourly].map(([at, usage], i) => ({ at, end: bins[i + 1] ?? end, ...binView(usage) })) : undefined,
    byProvider: [...byProvider].map(([provider, usage]) => ({ provider, ...usage }))
      .sort((a, b) => b.tokens - a.tokens || (a.provider ?? '').localeCompare(b.provider ?? '')),
    models: [...models].map(([model, usage]) => {
      const {input, cached, output} = perModel.get(model)!
      return { model, ...usage, input, cached, output }
    })
      .sort((a, b) => b.tokens - a.tokens || a.model.localeCompare(b.model)),
  }
}
