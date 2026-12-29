import type { FeedKey, ResetEvent, ResetPart, Source } from '../../shared/resets.ts'

type Row = Record<string, unknown>
type Kind = ResetEvent['kind']
const resets: Source = 'codex-resets.com'
const radar: Source = 'codex-reset.com'

function row(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}

function list(value: unknown) {
  return Array.isArray(value) ? value.slice(0, 500).map(row) : []
}

function text(value: unknown, max = 600) {
  if (typeof value !== 'string') return
  return value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/https?:\/\/t\.co\/\w+/gi, '').replace(/\s+/g, ' ').trim().slice(0, max) || undefined
}

function token(value: unknown) {
  if (typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value)) return value
}

function timestamp(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return
  const ms = Date.parse(value)
  if (Number.isFinite(ms) && ms > 0) return ms
}

export function deadlineTime(ms:number) {
  // 两站分别用整分和上一分钟的最后一毫秒表达同一截止时间。
  return ms % 60_000 === 59_999 ? ms+1 : ms
}

function number(value: unknown, max = Number.MAX_SAFE_INTEGER) {
  if (typeof value === 'number' && value >= 0 && value <= max) return value
}

function link(value: unknown, incident = false) {
  if (typeof value !== 'string') return
  const allowed = incident
    ? /^https:\/\/status\.openai\.com\/incidents\/[a-zA-Z0-9_-]{1,64}$/
    : /^https:\/\/x\.com\/[a-zA-Z0-9_]{1,32}\/status\/\d{1,24}$/
  const base = value.split(/[?#]/, 1)[0]
  if (allowed.test(base)) return base
}

function valid(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid reset feed')
}

function tags(value: unknown) {
  if (!Array.isArray(value)) return
  const values = value.slice(0, 12).map(token).filter(v => v !== undefined)
  return values.length ? [...new Set(values)] : undefined
}

function add(events: ResetEvent[], source: Source, entry: Row, kind: Kind,
  extra: Omit<ResetEvent,'id'|'at'|'kind'|'text'|'sources'|'url'> = {}) {
  const at = timestamp(entry.at ?? entry.announced_at ?? entry.source_at)
  const url = link(entry.url ?? row(entry.source).url)
  // 同一原帖下的独立预告各自有记录 ID，不能仅用原帖链接区分。
  const id = (kind==='scheduled' ? token(entry.id) : undefined) ?? url?.split('/').pop()
    ?? token(entry.id ?? entry.tweet_id) ?? (kind === 'watch' ? at : undefined)
  const body = text(entry.text) ?? text(entry.summary)
  if (!id || !at || !body) return
  const announced = timestamp(entry.announced_at)
  const incident = list(entry.incident_links).find(item => item.evidence === 'explicit')
  const incidentId = token(incident?.incident_id)
  const state = kind === 'banked' && !extra.confirmed ? 'pending:' : ''
  events.push({
    id: kind + ':' + state + id, kind, sources: [source], at, text: body, url,
    audience:tags(entry.audience), reasons:tags(entry.reason_tags),
    announced:announced && announced < at ? announced : undefined,
    observed:entry.source === 'observed' || row(entry.source).type === 'observed' || entry.observation_result === 'reset_observed' || undefined,
    incidentUrl:incidentId ? 'https://status.openai.com/incidents/' + incidentId : undefined, ...extra,
  })
}

const canceled=(state:unknown)=>['withdrawn','cancelled','canceled','superseded'].includes(String(state))

function withdrawal(entry:Row,withdrawn:string[]) {
  if (!canceled(entry.status)) return false
  const id=token(entry.id)??link(entry.url??row(entry.source).url)?.split('/').pop()
  if (id) withdrawn.push(id)
  return true
}

function addReset(events: ResetEvent[], entry: Row, scheduled = false) {
  if (entry.preview===true || (entry.scope && entry.scope!=='global') || canceled(entry.status) ||
      (entry.reset_type !== 'regular' && entry.reset_type !== 'banked')) return
  const kind = entry.reset_type === 'banked' ? 'banked' : scheduled ? 'scheduled' : 'regular'
  const target=scheduled ? timestamp(entry.scheduled_for) : undefined
  add(events, resets, entry, kind, {
    confirmed: !scheduled, target: target && deadlineTime(target),
  })
}

function status(data: Row): ResetPart {
  const events: ResetEvent[] = []
  const stats = row(data.stats)
  const total = number(stats.total)
  valid(total !== undefined && Number.isInteger(total))
  // 同一条公告可能同时确认本次重置并预告下一次，不能只按帖子去重。
  if (data.latest_reset) {
    addReset(events, row(data.latest_reset))
    valid(events.length)
  }
  const plans = Array.isArray(data.scheduled_reset) ? list(data.scheduled_reset) : [row(data.scheduled_reset)]
  const withdrawn:string[]=[]
  for (const next of plans) {
    if (next.status === 'scheduled') {
      addReset(events, next, true)
      valid(events.some(e=>e.target && !e.confirmed))
    } else withdrawal(next,withdrawn)
  }
  const watch = row(data.active_watch)
  if (watch.level === 'strong' || watch.level === 'elevated') {
    const chance = number(watch.reset_chance_percent, 100)
    add(events, resets, {...watch,at:watch.observed_at}, 'watch', {
      score:chance, watchChance:chance, watchWindow:text(watch.forecast_window, 90), expires:timestamp(watch.expires_at),
    })
  }
  return {events, withdrawn:withdrawn.length?withdrawn:undefined, summary:{total,averageDays:number(stats.avg_interval_days),lastAt:timestamp(stats.last_reset_at)}}
}

function wait(value:unknown) {
  const stats = row(value)
  const sample = number(stats.sample)
  if (!sample || !Number.isInteger(sample)) return
  return {sample, median:number(stats.median_days), mean:number(stats.mean_days), longest:number(stats.longest_days)}
}

function percent(data: Row, period: '24h' | '48h') {
  const rounded = number(data['rounded_' + period], 100) ?? number(data['model_' + period], 100)
  const raw = number(data['raw_' + period], 1)
  return rounded ?? (raw !== undefined ? Math.round(raw * 100) : undefined)
}

function forecast(data: Row): ResetPart {
  const events: ResetEvent[] = []
  const outlook = row(data.reset_outlook)
  const updatedAt = timestamp(outlook.updated_at ?? data.updated_at)
  const probabilities = row(outlook.probabilities)
  const p24 = percent(probabilities, '24h')
  const p48 = percent(probabilities, '48h')
  const global24 = percent(row(data.probabilities), '24h')
  const global48 = percent(row(data.probabilities), '48h')
  const window = row(outlook.time_window)
  const alert = row(data.latest_alert)
  const signal = row(outlook.display_signal ?? data.official_signal)
  const active = alert.state === 'active' && alert.preview !== true && (!alert.scope || alert.scope === 'global')
  const score = number(row(signal.score).value ?? signal.score ?? (active && alert.kind === 'watch' ? alert.score : undefined), 100)
  valid(updatedAt && (p24 !== undefined || p48 !== undefined || score !== undefined || global24 !== undefined || global48 !== undefined))
  const times = Array.isArray(outlook.history_times_utc)
    ? outlook.history_times_utc.slice(-500).map(timestamp).filter((v):v is number=>v!==undefined && v<=updatedAt)
    : []
  const history = times.length ? [...new Set(times)].sort((a,b)=>a-b) : undefined
  const targetWindow = row(signal.window)
  const deadline = targetWindow.target_kind === 'deadline' || targetWindow.target_kind === 'exact'
  const rawTarget = deadline ? timestamp(targetWindow.target_at) : undefined
  const target = rawTarget && deadlineTime(rawTarget)
  const banked = signal.reset_type === 'banked'
  const announced = signal.signal_type === 'dated_commitment' && target && signal.reset_type === 'global' &&
    signal.preview !== true && (!signal.scope || signal.scope === 'global')
  const withdrawn = signal.tweet_id && signal.tweet_id === alert.id && !active && alert.state
  if (!withdrawn && signal.active !== false && (announced || banked || signal.delivery_destination === 'alerts')) {
    add(events, radar, signal, banked ? 'banked' : announced ? 'scheduled' : 'watch', {
      target: announced || banked ? target : undefined, confirmed: false, score,
    })
  }
  if (active && alert.kind === 'watch') {
    add(events, radar, alert, alert.reset_type === 'banked' ? 'banked' : 'watch', {
      score:number(alert.score, 100), confirmed:false, expires:timestamp(row(alert.window).end_at),
    })
  } else if (active && alert.kind === 'reset' && (!alert.reset_type || alert.reset_type === 'global')) {
    add(events, radar, alert, 'regular', {confirmed:true})
  }
  return {events:mergeEvents(events),withdrawn:canceled(alert.state)?token(alert.id):undefined,forecast:{
    updatedAt, p24, p48, signal:score, paceDays:number(row(outlook.pace).days),
    history, global24, global48, wait:wait(outlook.wait_comparison), globalWait:wait(data.wait_comparison),
    globalCount:number(row(outlook.history).global), bankedCount:number(row(outlook.history).banked),
    globalLastAt:timestamp(data.last_reset_at),
    lastAt:timestamp(row(outlook.last_opportunity).at),
    windowStart:window.timezone === 'UTC' ? number(window.start_hour, 23) : undefined,
    windowEnd:window.timezone === 'UTC' ? number(window.end_hour, 24) : undefined,
  }}
}

function timeline(data: Row): ResetPart {
  valid(Array.isArray(data.events))
  const events: ResetEvent[] = []
  for (const entry of list(data.events)) {
    const type = entry.group ?? entry.type
    const observed = entry.observation_result === 'reset_observed'
    const confirmed = entry.preview !== true && (observed || entry.confirmed === true)
    const at = entry.observed_at ?? entry.effective_at ?? entry.announced_at
    const banked = entry.reset_kind === 'banked' || entry.banked_grant === true ||
      (type === 'credits' && entry.banked_state === 'available')
    if (banked) {
      const delivered = entry.preview !== true &&
        (entry.banked_state === 'available' || (confirmed && type === 'reset' && !entry.banked_state))
      const grant = delivered ? 'available' : entry.banked_state === 'arriving' ? 'arriving'
        : entry.banked_state === 'announced' ? 'announced' : 'update'
      add(events, radar, {...entry,at}, 'banked', {confirmed:delivered,grant})
    }
    if (type === 'reset' && entry.reset_kind !== 'banked' && (!banked || !entry.banked_state || observed)) {
      const global = entry.scope === undefined || entry.scope === 'global'
      const kind = confirmed && global ? 'regular' : entry.announcement_state === 'announced' && global ? 'watch' : 'post'
      add(events, radar, {...entry,at}, kind, {confirmed:kind === 'regular',
        expires:kind === 'watch' ? timestamp(row(entry.official_window).end_at) : undefined})
    } else if (!banked) {
      add(events, radar, entry, type === 'credits' ? 'credit' : 'post')
    }
  }
  for (const entry of list(data.milestones)) {
    const users = number(entry.users_m)
    if (users) add(events, radar, entry, 'milestone', {users,growth:number(entry.delta_users),gapDays:number(entry.gap_days)})
  }
  valid(!data.events.length || events.length)
  return {events}
}

function feed(data: Row): ResetPart {
  valid(Array.isArray(data.tweets) || Array.isArray(data.banked_observations))
  const events: ResetEvent[] = []
  for (const entry of list(data.tweets)) {
    if (entry.kind !== 'other') add(events, radar, entry, 'post')
  }
  for (const entry of list(data.banked_observations)) {
    add(events, radar, entry, 'banked', {confirmed:entry.banked_state === 'available',
      grant:entry.banked_state === 'available'?'available':'update'})
  }
  const signal = row(data.signal)
  if (signal.active === true) add(events, radar, signal, 'post')
  return {events:mergeEvents(events),stale:data.stale === true}
}

function service(data: Row): ResetPart {
  const current = row(data.current)
  const stats = row(data.stats)
  const checkedAt = timestamp(data.checked_at ?? current.checked_at)
  const status = token(current.codex)
  valid(checkedAt && status && Array.isArray(data.incidents))
  const surfaces = list(current.surfaces).flatMap(entry => {
    const id = token(entry.id)
    const state = token(entry.status)
    return id && state ? [{id,status:state}] : []
  })
  const incidents = list(data.incidents).slice(0,100).flatMap(entry => {
    const id = token(entry.id)
    const at = timestamp(entry.started_at)
    const name = text(entry.name, 250)
    if (!id || !at || !name || entry.codex_related === false) return []
    const updates = list(entry.updates).slice(-12).flatMap(update=>{
      const at=timestamp(update.at)
      const body=text(update.body, 500)
      return at && body ? [{at,body,state:token(update.status)}] : []
    }).sort((a,b)=>b.at-a.at)
    return [{id,name,at,resolvedAt:timestamp(entry.resolved_at),url:link(entry.source_url,true),
      updates,state:token(entry.status),impact:token(entry.impact),surfaces:tags(entry.surfaces)}]
  }).sort((a,b) => b.at-a.at)
  return {events:[], stale:data.stale === true, service:{
    checkedAt, status, surfaces, incidents, count:number(stats.incident_count) ?? incidents.length,
    recoveryMinutes:number(stats.median_recovery_minutes),
    open:number(stats.open_incident_count),resolved:number(stats.resolved_incident_count),compensated:number(stats.explicit_compensation_count),
  }}
}

export function parseFeed(key: FeedKey, raw: unknown): ResetPart {
  const data = row(raw)
  const result = parsePart(key, data)
  if (data.stale === true || row(data.meta).stale === true || row(data.data).stale === true) result.stale = true
  return result
}

function parsePart(key: FeedKey, data: Row): ResetPart {
  switch (key) {
    case 'status': return status(row(data.data))
    case 'resets': {
      valid(Array.isArray(data.data))
      const events: ResetEvent[] = []
      const withdrawn:string[]=[]
      for (const entry of list(data.data)) {
        if (!withdrawal(entry,withdrawn)) addReset(events, entry, entry.status === 'scheduled')
      }
      valid(!data.data.length || events.length || withdrawn.length)
      return {events,withdrawn:withdrawn.length?withdrawn:undefined}
    }
    case 'forecast': return forecast(data)
    case 'timeline': return timeline(data)
    case 'feed': return feed(data)
    case 'service': return service(data)
  }
}

// 同一原帖可公告多件事。保留不同事件，只把无独立内容的转帖并到公告中。
export function mergeEvents(events: ResetEvent[]): ResetEvent[] {
  const merged = new Map<string, ResetEvent>()
  const combine = (event: ResetEvent, other: ResetEvent) => ({
    ...event, url:event.url ?? other.url, target:event.target ?? other.target, score:event.score ?? other.score,
    confirmedThrough:event.confirmedThrough??other.confirmedThrough,
    watchChance:event.watchChance ?? other.watchChance,watchWindow:event.watchWindow ?? other.watchWindow,
    expires:event.expires ?? other.expires,observed:event.observed ?? other.observed,grant:event.grant ?? other.grant,
    announced:event.announced ?? other.announced,reasons:event.reasons ?? other.reasons,incidentUrl:event.incidentUrl ?? other.incidentUrl,
    audience:event.audience ?? other.audience, sources:[...new Set([...event.sources,...other.sources])].sort(),
  })
  for (const event of events) {
    const old = merged.get(event.id)
    if (!old) {
      merged.set(event.id, event)
      continue
    }
    const prefer = event.kind === 'scheduled' ? event.sources.includes(resets) : event.sources.includes(radar)
    if (event.kind==='regular' && event.confirmed && old.confirmed && Math.abs(old.at-event.at)>=6*3600000) {
      const other=prefer?old:event
      const id=other.id+':'+other.at
      merged.set(id,{...other,id})
      if (prefer) merged.set(event.id,event)
      continue
    }
    merged.set(event.id, prefer ? combine(event, old) : combine(old, event))
  }
  for (const [key,event] of merged) {
    if (event.kind !== 'watch' && event.kind !== 'post') continue
    const id = key.split(':').at(-1)
    const matches = ['scheduled','regular','banked','banked:pending','credit']
    if (event.kind === 'post') matches.push('watch')
    const related = matches.map(kind => merged.get(kind + ':' + id)).find(Boolean)
    if (!related) continue
    merged.set(related.id, combine(related,event))
    merged.delete(key)
  }
  const rounds:ResetEvent[]=[]
  const ordered=[...merged.values()].sort((a,b)=>b.at-a.at || a.id.localeCompare(b.id))
  for (const event of ordered) {
    if (event.kind!=='regular' && event.kind!=='scheduled') continue
    const match=rounds.find(r=>r.kind===event.kind && (event.kind==='scheduled'
      ? !!event.target && event.target===r.target
      : Math.abs(r.at-event.at)<15*60_000 && !event.sources.some(source=>r.sources.includes(source))))
    if (!match) {rounds.push(event);continue}
    merged.set(match.id,combine(merged.get(match.id)!,event))
    merged.delete(event.id)
  }
  return [...merged.values()].sort((a,b) => b.at-a.at || a.id.localeCompare(b.id))
}
