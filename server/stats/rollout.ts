import type { SessionStat } from '../../shared/types.ts'
import { ContextProfile } from './context.ts'

type Counts = Pick<SessionStat, 'input' | 'cached' | 'output' | 'reasoning'>
export type WeeklyReading = { at:number; resetAt:number; used:number; plan?:string }
export type Bucket = Counts & {
  day: string; model: string; provider?: string; updatedAt: number; estimated: boolean; order: number
  responseId?: string; conflict?: boolean; weekly?: WeeklyReading; plan?: string
  turn?: Turn
}
export type Turn = {
  id: string; order: number; ended?: number; success?: boolean; duration?: number; ttft?: number
  model?: string; provider?: string; records: number; mixed?: boolean
}
export type Compaction = { at: number; order: number; responseId?: string; turn?: Turn; canonical: boolean }
type Fields = Record<string, unknown>

export const zero = (): Counts => ({ input: 0, cached: 0, output: 0, reasoning: 0 })

export function add(target: Counts, counts: Counts) {
  target.input += counts.input
  target.cached += counts.cached
  target.output += counts.output
  target.reasoning += counts.reasoning
}

export function localDay(ms: number) {
  const date = new Date(ms)
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(n => String(n).padStart(2, '0')).join('-')
}

function fields(value: unknown): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {}
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
}

function usage(value: unknown): Counts {
  const data = fields(value)
  const input = count(data.input_tokens)
  const output = count(data.output_tokens)
  return {
    input, output,
    cached: Math.min(input, count(data.cached_input_tokens)),
    reasoning: Math.min(output, count(data.reasoning_output_tokens)),
  }
}

function identifier(value: unknown) {
  return typeof value === 'string' && /^[\w.-]{1,100}$/.test(value) ? value : undefined
}

function sensitive(value: string) {
  return /(?:^|[\s/.:_-])(?:[srp]k[-_]|sess[-_]|gh[pousr]_|github_pat_|AIza|eyJ|bearer|password|secret|token|api[-_]?key|authorization)|[a-z\d]{32,}|:\/\/|\/\/|\.\./i.test(value)
}

function provider(value: unknown) {
  if (typeof value !== 'string' || sensitive(value)) return undefined
  return /^[\p{L}\p{N}][\p{L}\p{N}_.+-]{0,47}$/u.test(value) ? value : undefined
}

function model(value: unknown, previous: string) {
  if (value == null) return previous
  return typeof value === 'string' && !sensitive(value)
    && /^[\p{L}\p{N}][\p{L}\p{N}_./:+() -]{0,127}$/u.test(value) ? value : 'unknown'
}

export class Rollout {
  session: SessionStat
  turns: Turn[] = []
  compactions: Compaction[] = []
  context?: Counts & { at: number }
  categories?: ReturnType<ContextProfile['snapshot']>
  private profile = new ContextProfile()
  private turn?: Turn
  private records: Bucket[] = []
  private snapshots: Bucket[] = []
  private previous = zero()
  private lastResponse?: Bucket
  private start = 0
  // 压缩、下一轮开始和用量记录可能落在同一毫秒，按会话中的先后顺序区分。
  private order = 0
  private turnOutput = 0
  private hasRecords = false
  private responses = new Map<string, Bucket>()

  constructor(threadId: string) {
    this.session = { threadId, model: 'unknown', updatedAt: 0, files: [], ...zero() }
  }

  *buckets() {
    yield* this.records
    yield* this.snapshots
  }

  private credit(time: number, amount: Counts, estimated: boolean) {
    if (estimated && !amount.input && !amount.output) return
    const { model, provider } = this.session
    const list = estimated ? this.snapshots : this.records
    const bucket: Bucket = {
      ...amount, cached: Math.min(amount.input, amount.cached), reasoning: Math.min(amount.output, amount.reasoning),
      day: localDay(time), model, provider, updatedAt: time, estimated, turn: this.turn, order: ++this.order,
    }
    list.push(bucket)
    return bucket
  }

  private finishTurn(time: number, event?: Fields) {
    this.lastResponse = undefined
    for (const bucket of this.snapshots) {
      this.records.push(bucket)
      this.turnOutput += bucket.output
    }
    const elapsed = count(event?.duration_ms) || (this.start ? time - this.start : 0)
    if (this.turn && event?.turn_id === this.turn.id && time >= this.start) {
      const finished = event.type !== 'turn_aborted'
      this.turn.ended = time
      if (finished || event.error) this.turn.success = finished && !event.error
      this.turn.duration = count(event.duration_ms) || undefined
      const ttft = count(event.time_to_first_token_ms)
      if (ttft && this.turn.duration && ttft <= this.turn.duration) this.turn.ttft = ttft
    }
    if (this.turnOutput && elapsed > 0) {
      this.session.tokensPerSecond = Math.round(this.turnOutput * 10_000 / elapsed) / 10
    }
    this.snapshots.length = 0
    this.turnOutput = this.start = 0
    this.hasRecords = false
    this.turn = undefined
  }

  private record(time: number, p: Fields) {
    this.lastResponse = undefined
    if (p.thread_id && p.thread_id !== this.session.threadId) return
    const detail = fields(p.usage)
    if (!Number.isSafeInteger(detail.input_tokens) && !Number.isSafeInteger(detail.output_tokens)) return
    const response = typeof p.response_id === 'string' ? p.response_id.trim() : ''
    const runningTotal = count(fields(p.thread_token_usage).total_tokens)
    const id = response ? 'r:' + response : runningTotal ? 't:' + runningTotal : undefined
    const key = id && id.length <= 258 ? (identifier(p.turn_id) ?? '') + ':' + id : undefined
    const label = model(p.model, this.session.model)
    const amount = usage(detail)
    const verified = p.thread_id === this.session.threadId && response === p.response_id && /^[\w.:-]{1,256}$/.test(response)
      && amount.input === detail.input_tokens && amount.output === detail.output_tokens
      && amount.cached === (detail.cached_input_tokens ?? 0)
    const prior = key && this.responses.get(key)
    if (prior) {
      if (verified) {
        prior.responseId = response
        if (prior.updatedAt !== time || prior.model !== label || prior.input !== amount.input
          || prior.cached !== amount.cached || prior.output !== amount.output) prior.conflict = true
      }
      return
    }
    this.hasRecords = true
    this.snapshots.length = 0
    this.session.model = label
    this.turnOutput += amount.output
    const bucket = this.credit(time, amount, false)
    if (bucket && this.turn) {
      if (!verified || p.turn_id !== this.turn.id || this.turn.provider !== bucket.provider) {
        this.turn.mixed = true
        bucket.turn = undefined
      } else {
        if (this.turn.records && this.turn.model !== label) this.turn.mixed = true
        this.turn.model = label
        this.turn.records++
      }
    }
    if (key && bucket) {
      this.responses.set(key, bucket)
      if (verified) bucket.responseId = response
      if (verified && bucket.turn && amount.input + amount.output > 0) this.lastResponse = bucket
    }
  }

  private observe(time:number, event:Fields) {
    const row = this.lastResponse
    this.lastResponse = undefined
    if (!row?.turn || row.turn !== this.turn || row.conflict || time < row.updatedAt || time - row.updatedAt > 10_000) return
    if (event.thread_id != null && event.thread_id !== this.session.threadId ||
        event.turn_id != null && event.turn_id !== row.turn.id ||
        event.response_id != null && event.response_id !== row.responseId) return
    // token_count 不一定带响应标识。只接纳同轮下一条、逐项用量与响应吻合的额度。
    const last = fields(fields(event.info).last_token_usage)
    if (row.input !== last.input_tokens || row.output !== last.output_tokens ||
        row.cached !== (last.cached_input_tokens ?? 0) || row.reasoning !== (last.reasoning_output_tokens ?? 0)) return
    const rates = fields(event.rate_limits)
    if (rates.limit_id !== 'codex') return
    const plan = typeof rates.plan_type === 'string' && /^[a-z0-9_-]{1,48}$/i.test(rates.plan_type)
      ? rates.plan_type.toLowerCase() : undefined
    if (plan) row.plan = plan
    const weekly = [fields(rates.primary), fields(rates.secondary)].filter(w => w.window_minutes === 10080)
    if (weekly.length !== 1) return
    const used = weekly[0].used_percent
    const resetAt = count(weekly[0].resets_at) * 1000
    if (typeof used !== 'number' || !(used >= 0 && used <= 100) || resetAt <= time || resetAt-time > 604805000) return
    row.weekly = {at:time, resetAt, used, plan}
  }

  private snapshot(time: number, info: Fields) {
    const last = fields(info.last_token_usage)
    const size = count(info.model_context_window)
    if (size) this.session.contextSize = size
    const used = count(last.total_tokens) || count(last.input_tokens) + count(last.output_tokens)
    if (used) {
      this.session.contextUsed = used
      const parts = usage(last)
      this.context = parts.input + parts.output === used && (last.cached_input_tokens ?? 0) === parts.cached
        ? { at: time, ...parts } : undefined
      this.categories = this.context ? this.profile.snapshot(used) : undefined
    }
    if (!info.total_token_usage) return
    const total = usage(info.total_token_usage)
    const prev = this.previous
    this.previous = total
    if (this.hasRecords) return
    const reset = total.input < prev.input || total.output < prev.output
    this.credit(time, reset ? usage(last) : {
      input: total.input - prev.input, output: total.output - prev.output,
      cached: Math.max(0, total.cached - prev.cached),
      reasoning: Math.max(0, total.reasoning - prev.reasoning),
    }, true)
  }

  private compact(at: number, record?: Fields) {
    const prior = this.compactions.at(-1)
    if (prior && prior.turn === this.turn && at >= prior.at && at - prior.at <= 5000) {
      if (!record) return
      if (!prior.canonical) this.compactions.pop()
    }
    const id = record?.compaction_response_id
    this.compactions.push({
      at, order: ++this.order, turn: this.turn, canonical: !!record,
      responseId: typeof id === 'string' && /^[\w.:-]{1,256}$/.test(id) ? id : undefined,
    })
    this.profile.compact(record ?? {})
    this.categories = undefined
    this.context = undefined
    delete this.session.contextUsed
  }

  private patches(p: Fields) {
    if (p.success === false || (p.success !== true && p.status !== 'completed')) return
    for (const path of Object.keys(fields(p.changes))) {
      const name = path.split(/[\\/]/).pop()
      if (!name || name.length > 120 || /^(?:\.|id_rsa|id_ed25519)|[\x00-\x1f\x7f]/i.test(name)) continue
      const files = this.session.files
      if (files.includes(name)) continue
      files.unshift(name)
      if (files.length > 24) files.pop()
    }
  }

  line(line: Buffer) {
    const tags = line.toString('utf8', 0, 512).matchAll(/"type"\s*:\s*"([^"]+)"/g)
    const tag = tags.next().value?.[1]
    if (!tag || !['session_meta', 'turn_context', 'token_usage_record', 'event_msg', 'compacted', 'response_item'].includes(tag)) return false
    if (tag === 'response_item' && (line.length > 64 * 1024 ||
        !/^(?:message|(?:function|custom_tool)_call(?:_output)?)$/.test(tags.next().value?.[1] ?? ''))) return false
    if (tag === 'event_msg') {
      const event = tags.next().value?.[1] ?? ''
      if (!/^(?:token_count|(?:task|turn)_(?:started|complete)|turn_aborted|patch_apply_end|item_completed|context_compacted)$/.test(event)) return false
      if (event === 'item_completed' && !/^(?:FileChange|file_change|ContextCompaction|context_compaction)$/.test(tags.next().value?.[1] ?? '')) return false
    }
    let row: Fields
    try {
      row = fields(JSON.parse(line.toString('utf8')))
    } catch {
      return false
    }
    const p = fields(row.payload)
    const time = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN
    if (!Number.isFinite(time)) return false
    const session = this.session
    if (row.type === 'response_item') {
      if (!p.thread_id || p.thread_id === session.threadId) this.profile.record(p)
      return true
    }
    session.updatedAt = Math.max(time, session.updatedAt)
    if (row.type === 'session_meta') {
      this.lastResponse = undefined
      if (p.id && p.id !== session.threadId) return false
      this.profile.start(p)
      session.provider = provider(p.model_provider)
      const spawn = fields(fields(fields(p.source).subagent).thread_spawn)
      session.parentId = identifier(p.parent_thread_id) ?? identifier(spawn.parent_thread_id) ?? session.parentId
    } else if (row.type === 'turn_context') {
      this.lastResponse = undefined
      session.model = model(p.model, session.model)
      if (this.turn && p.turn_id === this.turn.id && !this.turn.records) this.turn.model = session.model
    } else if (row.type === 'compacted') {
      this.compact(time, p)
    } else if (row.type === 'token_usage_record') {
      this.record(time, p)
    } else if (row.type === 'event_msg') {
      switch (p.type) {
        case 'task_started':
        case 'turn_started':
          this.finishTurn(time)
          this.start = time
          if (identifier(p.turn_id)) {
            this.turn = { id: p.turn_id as string, order: ++this.order, provider: session.provider, records: 0 }
            this.turns.push(this.turn)
          }
          if (count(p.model_context_window)) session.contextSize = count(p.model_context_window)
          break
        case 'task_complete':
        case 'turn_complete':
        case 'turn_aborted':
          this.finishTurn(time, p)
          break
        case 'token_count':
          this.observe(time, p)
          this.snapshot(time, fields(p.info))
          break
        case 'patch_apply_end':
          this.patches(p)
          break
        case 'context_compacted':
          this.compact(time)
          break
        case 'item_completed': {
          const item = fields(p.item)
          if (item.type === 'FileChange' || item.type === 'file_change') this.patches(item)
          if (item.type === 'ContextCompaction' || item.type === 'context_compaction') {
            this.compact(time)
          }
          break
        }
      }
    }
    return true
  }
}
