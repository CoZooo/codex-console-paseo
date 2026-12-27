import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { object, str, type Json } from '../accounts/auth.ts'
import type { Bucket } from './rollout.ts'

export type Timing = {
  success: boolean; retries?: number; duration?: number; ttft?: number; compacted?: boolean
  output?: number; input?: number; threadId?: string; visibleOnly?: boolean; firstText?: number
  start?: number; cached?: number
}
export type Timings = Map<string, Timing | null>

export function measured(row: Bucket, threadId: string, timings: Timings, compacted = false) {
  if (!row.responseId || row.conflict) return
  const timing = timings.get(row.responseId)
  if (!timing || (timing.threadId && timing.threadId !== threadId)
    || (timing.input != null && timing.input !== row.input)
    || (timing.cached != null && timing.cached !== row.cached)
    || (timing.start && timing.duration && Math.abs(timing.start + timing.duration - row.updatedAt) > 60_000)
    || (timing.output != null && timing.output !== row.output)) return
  const result: {
    retries?: number; success: boolean; compacted?: boolean; ttft?: number; visibleOnly?: boolean
    generationMs?: number; speed?: number
  } = { retries: timing.retries, success: timing.success, compacted: compacted || timing.compacted }
  if (!timing.success || !timing.ttft || !timing.duration || timing.ttft > timing.duration) return result
  result.ttft = timing.ttft
  const started = timing.visibleOnly ? timing.firstText : timing.ttft
  if (!started || started < timing.ttft) return result
  const generation = timing.duration - started
  const emitted = timing.visibleOnly ? row.output - row.reasoning : row.output
  if (generation > 0 && timing.output === row.output && emitted > 0 && !result.compacted) {
    result.generationMs = generation
    result.speed = 1000 * emitted / generation
    result.visibleOnly = timing.visibleOnly
  }
  return result
}

function integer(n: unknown) {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined
}

function magpie(row: Json): Timing | undefined {
  const status = integer(row.status)
  if (row.provider !== 'codex' || !status || row.source || row.handed_on || row.rejected) return
  const input = integer(row.in)
  const cached = integer(row.cache_read)
  const attempts = integer(row.tries)
  const success = status >= 200 && status < 300 && !row.err && !row.err_type
  return {
    success, retries: attempts ? attempts - 1 : undefined,
    start: typeof row.t === 'string' ? integer(Date.parse(row.t)) : undefined,
    cached: row.cache_unknown ? undefined : cached,
    duration: integer(row.ms), ttft: integer(row.ttft_ms),
    input: input != null && cached != null ? input + cached + (integer(row.cache_write) ?? 0) : undefined,
    output: integer(row.out), compacted: row.compaction === true,
    firstText: integer(row.first_text_ms),
    visibleOnly: !!(row.reasoning_hidden || (integer(row.reasoning) && !integer(row.first_reasoning_ms))),
  }
}

function plus(row: Json): Timing | undefined {
  if (typeof row.success !== 'boolean' || row.locallyRejected || row.state === 'running') return
  const usage = object(row.usage)
  return {
    success: row.success, retries: integer(row.autoRetries), threadId: str(row.threadId),
    start: integer(row.startedAtMs), cached: integer(usage.cachedTokens),
    duration: integer(row.durationMs), ttft: integer(row.firstTokenMs),
    input: integer(usage.inputTokens), output: integer(usage.outputTokens),
  }
}

function nested(outer?: Timing | null, inner?: Timing | null): Timing | null {
  // Codex++ 转发到 Magpie 时，只采用同一响应完整外层请求的耗时。
  if (!outer?.success || !inner?.success || !outer.start || !inner.start ||
      !outer.duration || !inner.duration || !outer.threadId ||
      outer.input == null || outer.input !== inner.input || outer.output == null || outer.output !== inner.output ||
      outer.cached == null || outer.cached !== inner.cached || inner.start < outer.start ||
      outer.start + outer.duration < inner.start + inner.duration) return null
  const firstText = inner.firstText ? inner.start - outer.start + inner.firstText : undefined
  return { ...outer, compacted: inner.compacted, visibleOnly: inner.visibleOnly, firstText }
}

async function readTimingFile(path: string, source: 'magpie' | 'plus') {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  const result: Timings = new Map()
  try {
    const stat = await file.stat()
    if (!stat.isFile() || !stat.size) return result
    const start = Math.max(0, stat.size - 32 * 1024 * 1024)
    const lines = file.readLines({ start, end: stat.size - 1, autoClose: false })
    const field = source === 'magpie' ? 'response_id' : 'finalResponseId'
    for await (const line of lines) {
      if (line.length > 1024 * 1024 || !line.includes(field)) continue
      let row: Json
      try { row = object(JSON.parse(line)) } catch { continue }
      const id = str(row[field])
      if (!id || !/^[\w.:-]{1,256}$/.test(id)) continue
      const timing = source === 'magpie' ? magpie(row) : plus(row)
      if (timing) result.set(id, result.has(id) ? null : timing)
    }
  } finally {
    await file.close()
  }
  return result
}

export function gatewayTimings() {
  let cached: { key: string; at: number; data: Promise<Timings> } | undefined
  const read = (env = process.env, home = homedir()) => {
    const plusPath = join(env.CODEX_PLUS_STATE_DIR || join(home, '.codex-session-delete'), 'request-log.jsonl')
    const xdg = env.XDG_CONFIG_HOME
    const magpiePath = join(xdg && isAbsolute(xdg) ? xdg : join(home, '.config'), 'magpie', 'usage.jsonl')
    const key = JSON.stringify([plusPath, magpiePath])
    if (cached?.key === key && Date.now() - cached.at < 15_000) return cached.data
    const data = Promise.allSettled([readTimingFile(plusPath, 'plus'), readTimingFile(magpiePath, 'magpie')])
      .then(results => {
        const merged: Timings = new Map()
        for (const result of results) {
          if (result.status !== 'fulfilled') continue
          for (const [id, timing] of result.value) {
            merged.set(id, merged.has(id) ? nested(merged.get(id), timing) : timing)
          }
        }
        return merged
      })
    cached = { key, data, at: Date.now() }
    return data
  }
  read.invalidate = (through: number) => {
    if (cached && cached.at <= through) cached = undefined
  }
  return read
}

export const readGatewayTimings = gatewayTimings()
