import { homedir } from 'node:os'
import { join } from 'node:path'
import type { PluginServerContext } from '@getpaseo/plugin/server'
import { telemetryRpc, type Sample, type Telemetry, type TelemetryInput } from '../../shared/telemetry.ts'
import { attributionDays, windowFor, type Attribution } from './index.ts'
import { reportModel } from '../../shared/pricing.ts'
import { add, zero, type Bucket, type Turn } from './rollout.ts'
import { measured, readGatewayTimings, type Timings } from './timings.ts'

type Health = Telemetry['models'][number] & {
  latency: number; timed: number; turnLatency: number; timedTurns: number; output: number; generation: number
}

function health(model: string): Health {
  return {
    model, turns: 0, failed: 0, compactions: 0, traced: 0, retries: 0, retrySamples: 0, errors: 0,
    latency: 0, timed: 0, turnLatency: 0, timedTurns: 0, output: 0, generation: 0,
  }
}

function conversationSummary(samples: Sample[], requests: number): NonNullable<Telemetry['summary']> {
  const totals = zero()
  let counted = 0, generation = 0, output = 0, peak = 0, latency = 0, timed = 0
  let visibleOnly = false
  for (const s of samples) {
    add(totals, s)
    if (s.compacted) continue
    if (s.ttft) {
      latency += s.ttft
      timed++
    }
    if (s.generationMs && s.speed != null) {
      generation += s.generationMs
      output += s.visibleOnly ? s.output - s.reasoning : s.output
      if (s.visibleOnly) visibleOnly = true
      peak = Math.max(peak, s.speed)
      counted++
    }
  }
  return {
    ...totals, requests, samples: counted,
    speed: generation ? 1000 * output / generation : undefined,
    peak: counted ? peak : undefined,
    firstToken: timed ? latency / timed : undefined,
    visibleOnly: visibleOnly || undefined,
  }
}

function sampleOf(row: Bucket, threadId: string, timings: Timings, compacted: boolean, allowTurn: boolean): Sample {
  const { model, provider, input, cached, output, reasoning, updatedAt: at, turn } = row
  const sample: Sample = { at, model, provider, input, cached, output, reasoning }
  if (compacted) sample.compacted = true
  if (allowTurn && turn?.records === 1 && !turn.mixed && turn.ended && !row.estimated) {
    sample.turnTtft = turn.ttft
    sample.turnMs = turn.duration
    sample.turnSuccess = turn.success
  }
  return Object.assign(sample, measured(row, threadId, timings, compacted))
}

export async function readTelemetry(roots: string[], input: TelemetryInput,
  timings: Timings, owners?: Attribution): Promise<Telemetry> {
  const { entries, matches, inRange, conflicts } = await windowFor(roots, input, owners)
  const models = new Map<string, Health>()
  const group = (raw: string) => {
    const model=reportModel(raw)
    let entry = models.get(model)
    if (!entry) {
      entry = health(model)
      models.set(model, entry)
    }
    return entry
  }
  const detail: Sample[] = []
  let compactions = 0
  let context: Telemetry['context']
  let categories: Telemetry['categories']
  let requests = 0
  let lastCompactionAt = 0
  let lastCompactionCall: number | undefined
  for (const { session, rollout, buckets } of entries) {
    if (input.threadId && input.threadId !== session.threadId) continue
    const selected = buckets.filter(matches)
    const filtered = !!(input.weekly || input.accountId || input.provider || input.model)
    if (input.threadId && !filtered && rollout.context && inRange(rollout.context.at)) {
      context = { ...rollout.context }
      categories = rollout.categories
    }
    const turns = new Map<Turn, number>()
    const valid = new Set<string>()
    for (const b of selected) {
      if (b.turn && !b.estimated) turns.set(b.turn, (turns.get(b.turn) ?? 0) + 1)
      if (b.responseId && !b.conflict && !conflicts.has(b.responseId)) valid.add(b.responseId)
    }
    const eligible = (turn: Turn) => !!turn.model && !turn.mixed && (!input.model || reportModel(input.model) === reportModel(turn.model))
      && (!input.provider || input.provider === turn.provider)
      && (turn.records ? turns.get(turn) === turn.records : !input.accountId && !input.weekly)
    for (const turn of rollout.turns) {
      if (!turn.model || !turn.ended || !inRange(turn.ended) || !eligible(turn) || turn.success === undefined) continue
      const m = group(turn.model)
      m.turns++
      if (!turn.success) m.failed++
      if (turn.ttft) {
        m.timedTurns++
        m.turnLatency += turn.ttft
      }
    }
    const marked = new Set<string>()
    const canonical = new Set(rollout.compactions.filter(c => c.canonical).map(c => c.turn))
    for (const item of rollout.compactions) {
      if (!inRange(item.at) || (!item.canonical && canonical.has(item.turn))) continue
      if (item.responseId) {
        if (marked.has(item.responseId)) continue
        if (filtered && !valid.has(item.responseId)) continue
        marked.add(item.responseId)
      } else if (filtered && (!item.turn || !eligible(item.turn))) continue
      compactions++
      lastCompactionAt = Math.max(lastCompactionAt, item.at)
      if (!item.responseId && item.turn?.model && eligible(item.turn)) group(item.turn.model).compactions++
    }
    for (const b of selected) {
      const id = b.responseId
      const matched = id && valid.has(id)
      const sample = sampleOf(b, session.threadId, matched ? timings : emptyTimings,
        !!(matched && marked.has(id)), !!b.turn && eligible(b.turn))
      if (input.threadId) {
        detail.push(sample)
        if (!b.estimated) requests++
      }
      const m = group(b.model)
      if (sample.compacted) {
        m.compactions++
        lastCompactionAt = Math.max(lastCompactionAt, sample.at)
        if (!id || !marked.has(id)) compactions++
      }
      if (sample.success != null) {
        m.traced++
        if (!sample.success) m.errors++
      }
      if (sample.retries != null) {
        m.retrySamples++
        m.retries += sample.retries
      }
      if (sample.ttft) {
        m.latency += sample.ttft
        m.timed++
      }
      if (sample.generationMs) {
        m.output += sample.visibleOnly ? sample.output - sample.reasoning : sample.output
        m.generation += sample.generationMs
      }
    }
    if (input.threadId && lastCompactionAt && !filtered && !input.range && input.days == null) {
      const count = selected.filter((b, i) => !b.estimated && !detail[i].compacted && b.updatedAt < lastCompactionAt).length
      if (count) lastCompactionCall = count
    }
  }
  const audit = detail.slice().reverse().sort((a, b) => b.at - a.at)
  const offset = input.offset ?? 0
  return {
    context, categories, compactions, lastCompactionCall,
    summary: input.threadId && detail.length ? conversationSummary(detail, requests) : undefined,
    models: [...models.values()].map(({ latency, timed, turnLatency, timedTurns, output, generation, ...m }) => ({
      ...m, firstToken: timed ? latency / timed : undefined, turnFirstToken: timedTurns ? turnLatency / timedTurns : undefined,
      speed: generation ? output * 1000 / generation : undefined,
    })),
    recent: audit.slice(0, 24).reverse(),
    audit: input.offset === undefined ? [] : audit.slice(offset, offset + 20),
  }
}

const emptyTimings: Timings = new Map()

export function registerTelemetry(server: PluginServerContext,
  owners?: (id?: string, weekly?: boolean, days?:number) => Promise<Attribution | undefined>,
  roots = [process.env.CODEX_HOME || join(homedir(), '.codex')]) {
  server.handle(telemetryRpc, async input => {
    const [samples, attribution] = await Promise.all([readGatewayTimings(), owners?.(input.accountId, input.weekly,attributionDays(input))])
    return readTelemetry(roots, input, samples, attribution)
  })
  return () => {}
}
