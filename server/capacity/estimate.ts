import { segments } from './intervals.ts'
import { estimate as priceFor, pricingKey, validModel } from '../../shared/pricing.ts'
import type { Account, CapacityReading, Price, Weekly } from '../../shared/types.ts'
import { acceptsWindow, quotaWindows } from '../../shared/quota.ts'
import type { Evidence, Point, Usage } from './types.ts'

const WEEK = 7 * 86_400_000
const LOOKBACK = 3 * WEEK
const RESET_SKEW = 5000
const EXTERNAL_GAP = 1.5
const EPS = 1e-8

function uniqueRequests(rows: Iterable<Usage>) {
  const unique = new Map<string, Usage | null>()
  for (const row of rows) {
    if (!row.requestId || !row.id || !Number.isFinite(row.at) ||
        ![row.input, row.output, row.cached].every(n => Number.isSafeInteger(n) && n >= 0) ||
        row.cached > row.input || row.input + row.output === 0) continue
    const prev = unique.get(row.requestId)
    if (prev === undefined) unique.set(row.requestId, row)
    else if (prev && (prev.id !== row.id || prev.input !== row.input ||
      prev.output !== row.output || prev.cached !== row.cached)) unique.set(row.requestId, null)
  }
  return [...unique.values()].filter((r): r is Usage => !!r).sort((a, b) => a.at - b.at)
}

function valid(point: Point) {
  return !!point.id && (point.minutes === 10080 || point.minutes === 300) && acceptsWindow(point.plan,point.minutes)
    && point.used >= 0 && point.used <= 100 && Number.isFinite(point.used)
    && point.at < point.resetAt && point.at >= point.resetAt - point.minutes * 60_000 - RESET_SKEW
}

export function deduplicate(sources: Evidence[]): Evidence {
  const points = new Map<string, Point>()
  for (const source of sources) {
    for (const point of source.points) {
      if (valid(point)) points.set([point.id, point.minutes, point.at, point.resetAt].join(':'), point)
    }
  }
  return {
    points: [...points.values()].sort((a, b) => a.at - b.at),
    requests: uniqueRequests(sources.flatMap(s => s.requests)),
  }
}

type Cycle = { reset: number; observations: Map<number, Point> }

function cycles(points: Point[], latest: Point, now: number) {
  const current: Cycle = { reset: latest.resetAt, observations: new Map() }
  const history: Cycle[] = []
  const eligible = points.filter(p => p.id === latest.id && p.minutes === 10080 &&
    p.at <= latest.at && p.resetAt > now - LOOKBACK && valid(p))
  for (const p of eligible.sort((a, b) => b.resetAt - a.resetAt)) {
    let cycle = current
    if (Math.abs(p.resetAt - latest.resetAt) > RESET_SKEW) {
      if (p.resetAt > now || p.resetAt > latest.resetAt - WEEK + RESET_SKEW) continue
      const prior = history.at(-1)
      if (!prior || prior.reset - p.resetAt > RESET_SKEW) {
        cycle = { reset: p.resetAt, observations: new Map() }
        history.push(cycle)
      } else cycle = prior
    }
    cycle.observations.set(p.at, p)
  }
  current.observations.set(latest.at, latest)
  return { current, history }
}

function confidence(percent: number, requests: number): NonNullable<Weekly['confidence']> {
  if (percent + EPS >= 10 && requests >= 25) return 'high'
  if (percent + EPS >= 3 && requests >= 8) return 'medium'
  if (percent + EPS >= 1 && requests >= 3) return 'low'
  return 'insufficient'
}

function evaluate(cycle: Cycle, calls: Usage[], prices: Record<string, Price>, plan?: string) {
  const points = [...cycle.observations.values()].sort((a, b) => a.at - b.at)
  if (plan) {
    const incompatible = points.findLastIndex(p => !!p.plan && p.plan.trim().toLowerCase() !== plan)
    if (incompatible >= 0) points.splice(0, incompatible + 1)
  }
  const end = points.at(-1)?.at ?? -Infinity
  const rows = calls.filter(r => r.at >= cycle.reset - WEEK - RESET_SKEW && r.at <= end && r.at < cycle.reset)
  let sampleTokens = 0, samplePercent = 0, sampleRequests = 0
  let externalPercent = 0, sampleInput=0, sampleCached=0, sampleOutput=0, importedRequests=0
  const intervals:NonNullable<Weekly['intervals']>=[]
  let cost = 0, pricedRequests = 0
  const missing = new Set<string>()
  // 必须有两个真实观测点。合并连续活动后按首尾差计算，抵消临时预扣和返还。
  for (const span of points.length > 1 ? segments(points, rows) : []) {
    const delta = span.end.used - span.start.used
    const included=span.active && span.first!==span.next
    if (delta!==0 || span.first!==span.next) intervals.push({
      from:span.start.at,to:span.end.at,usedFrom:span.start.used,usedTo:span.end.used,
      requests:span.next-span.first, included,
      tokens:rows.slice(span.first,span.next).reduce((sum,r)=>sum+r.input+r.output,0),
    })
    if (!span.active || span.first === span.next) {
      if (delta + EPS >= EXTERNAL_GAP) externalPercent += delta
      continue
    }
    samplePercent += delta
    for (let i = span.first; i < span.next; i++) {
      const row = rows[i]
      sampleTokens += row.input + row.output
      sampleInput+=row.input
      sampleCached+=row.cached
      sampleOutput+=row.output
      sampleRequests++
      if (row.imported) importedRequests++
      const price = priceFor(row, prices)
      if (price === undefined) {
        const key = pricingKey(row.model)
        if (validModel(key)) missing.add(key)
      } else {
        cost += price
        pricedRequests++
      }
    }
  }
  samplePercent = Math.max(0, samplePercent)
  const active = intervals.filter(row=>row.included)
  const sampleUsed=points.at(-1)?.used??0
  const strength=confidence(samplePercent,sampleRequests)
  return {
    observations: points.length, sampleTokens, samplePercent, sampleRequests, externalPercent, cost,
    sampleInput,sampleCached,sampleOutput,sampleUsed,importedRequests,
    sampleStart:active[0]?.from,sampleEnd:active.at(-1)?.to,intervals:intervals.slice(-40),
    pricedRequests, unpricedModels:[...missing].sort(),
    blockedByUnpriced:sampleRequests-pricedRequests > sampleRequests*0.2,
    confidence: strength==='high' && samplePercent<sampleUsed/2 ? 'medium' as const : strength,
  }
}

function estimate(points: Point[], rows: Usage[], prices: Record<string, Price>, latest: Point, now: number, selected?:Weekly['calibration']) {
  const { used, resetAt, at: updatedAt } = latest
  const { current, history } = cycles(points, latest, now)
  const calibration=selected && Math.abs(selected.resetAt-resetAt)<=RESET_SKEW ? selected : undefined
  if(calibration) {
    for(const time of current.observations.keys()) {
      if(time<calibration.start || time>(calibration.end??now)) current.observations.delete(time)
    }
  }
  const plan = latest.plan?.trim().toLowerCase()
  let sample = evaluate(current, rows, prices, plan)
  let historical = false
  if (!calibration && sample.confidence === 'insufficient' && plan) {
    for (const candidate of history) {
      if (candidate.observations.size < 2) continue
      const previousPlan = [...candidate.observations.values()].find(p => p.plan)?.plan?.trim().toLowerCase()
      if (plan !== previousPlan) continue
      const old = evaluate(candidate, rows, prices, plan)
      if (old.confidence !== 'high' && old.confidence !== 'medium') continue
      sample = old
      historical = true
      break
    }
  }
  const { cost, ...evidence } = sample
  const result: Weekly = { ...evidence, resetAt, used, updatedAt, historical,calibration }
  if (sample.pricedRequests) result.sampleDollars=cost
  if (sample.confidence === 'insufficient') {
    result.reason = sample.sampleRequests ? 'smallSample' : 'noSample'
    return result
  }
  if (historical) result.confidence = 'medium'
  const capacity = sample.sampleTokens * 100 / sample.samplePercent
  const remaining = (100 - used) / 100
  result.capacity = Math.round(capacity)
  result.remaining = Math.round(capacity * remaining)
  if (!sample.blockedByUnpriced && sample.pricedRequests >= 3 && Number.isFinite(cost)) {
    result.dollars = cost * 100 / sample.samplePercent
    result.dollarsLeft = result.dollars * remaining
    if (historical) {
      let tokens=0, spent=0
      for (const r of rows) {
        if (r.at < resetAt - WEEK || r.at > now || r.at >= resetAt) continue
        const amount=priceFor(r,prices)
        if(amount===undefined) continue
        tokens+=r.input+r.output
        spent+=amount
      }
      if (spent>0 && result.dollars>0) {
        result.capacity=Math.round(result.dollars*tokens/spent)
        result.remaining=Math.round(result.dollarsLeft*tokens/spent)
      }
    }
  }
  return result
}

export function weeklyEstimate(points: Point[], rows: Usage[], prices: Record<string, Price>): Weekly | undefined {
  const latest = points.filter(p => p.minutes === 10080 && valid(p)).sort((a, b) => a.at - b.at).at(-1)
  if (!latest) return
  return estimate(points, uniqueRequests(rows).filter(r => r.id === latest.id), prices, latest, latest.at)
}

export type TrendCache = Map<string,{key:string; readings:CapacityReading[]}>

function capacityTrend(points:Point[], rows:Usage[], prices:Record<string, Price>, latest:Point, week:Weekly) {
  const plan = latest.plan?.trim().toLowerCase()
  const observations = new Map<number,Point>()
  for (const p of points) {
    if (p.minutes !== 10080 || p.at > latest.at || p.at < (week.calibration?.start ?? 0)
      || Math.abs(p.resetAt - latest.resetAt) > RESET_SKEW) continue
    observations.set(p.at,p)
  }
  observations.set(latest.at,latest)
  const ordered = [...observations.values()].sort((a,b)=>a.at-b.at)
  const changed = ordered.findLastIndex(p=>plan && p.plan && p.plan.trim().toLowerCase() !== plan)
  const current = ordered.slice(changed+1)
  const calls = rows.filter(r=>r.at >= latest.resetAt - WEEK - RESET_SKEW && r.at <= latest.at)
  const readings:CapacityReading[] = []
  // 仅回放本周期真实快照；每次只用截至该时刻完成的请求，避免后来的用量改写早先的估算。
  const count = Math.min(current.length-1,24)
  for (let i=1;i<=count;i++) {
    const end = Math.ceil(i*(current.length-1)/count)
    const p = current[end]
    const reading = i === count ? week : estimate(current.slice(0,end+1), calls, prices,
      {...p,resetAt:latest.resetAt,plan}, p.at, week.calibration)
    const {capacity,remaining,dollars,dollarsLeft} = reading
    if (capacity == null || remaining == null) continue
    readings.push({at:p.at,capacity,remaining,dollars,dollarsLeft})
  }
  return readings
}

export function enrich(accounts: Account[], history: Evidence, prices: Record<string, Price>, now: number,
  calibrations:Record<string,Weekly['calibration']>={}, trends?:TrendCache) {
  for (const account of accounts) {
    const points = history.points.filter(p => p.id === account.id && valid(p) && p.at <= now)
    for (const w of account.windows) {
      if (!w.resetAt || !account.updatedAt || account.updatedAt > now) continue
      const point = { ...w, resetAt: w.resetAt, id: account.id, at: account.updatedAt, plan: account.plan }
      if (valid(point)) points.push(point)
    }
    const recent = points.filter(p => p.resetAt > now).sort((a, b) => a.at - b.at)
    // 完整配额快照缺少的窗口，不能用更早的会话记录补回。
    const reported = new Set(account.windows.map(w=>w.minutes))
    const eligible = recent.filter(p=>
      !account.updatedAt || !reported.size || reported.has(p.minutes) || p.at>account.updatedAt)
    const latest = eligible.findLast(p=>p.minutes===10080)
    account.plan ??= latest?.plan
    const live = quotaWindows(account.plan,eligible)
    if (latest) {
      const rows = history.requests.filter(r => r.id === account.id && r.at >= now - LOOKBACK - WEEK && r.at <= now)
      const point = { ...latest, plan: latest.plan ?? account.plan }
      const week = estimate(points, rows, prices, point, now,calibrations[account.id])
      if (trends && !week.historical && week.capacity != null) {
        const key = JSON.stringify([point,week.calibration,prices])
        let cached = trends.get(account.id)
        if (cached?.key !== key) {
          cached = {key,readings:capacityTrend(points,rows,prices,point,week)}
          trends.set(account.id,cached)
        }
        if (cached.readings.length >= 2) week.trend = cached.readings
      }
      account.weekly = week
    } else account.weekly = undefined
    const windows = new Map(quotaWindows(account.plan,account.windows).filter(w => !w.resetAt || w.resetAt > now).map(w => [w.minutes, w]))
    for (const {minutes,used,resetAt} of live) windows.set(minutes,{minutes,used,resetAt})
    account.windows = [...windows.values()].sort((a,b) => a.minutes - b.minutes)
    if (live.length) account.updatedAt = live.at(-1)?.at
    if (account.status === 'ready' && account.windows.some(w => w.used >= 100)) account.status = 'limited'
  }
}
