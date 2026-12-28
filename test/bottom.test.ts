import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contextUsage, placement, recentChart, speedReading } from '../client/bottom/model.ts'
import type { Sample, Telemetry } from '../shared/telemetry.ts'
import type { Dashboard, SessionStat } from '../shared/types.ts'

const call: Sample = { at: 123, model: 'sample', input: 80, cached: 60, output: 20, reasoning: 12 }
const session: SessionStat = { ...call, updatedAt: 123, files: [], contextSize: 200, contextUsed: 100, threadId: 'thread' }
const detail: Telemetry = { models: [], compactions: 0, context: call, recent: [call], audit: [] }
const categories = { messages: 80, tools: 10, rules: 10, paseo: 0, skills: 0, mcp: 0, agents: 0, system: 0, other: 0 }

test('context uses matching breakdowns and keeps cached and reasoning tokens inside their parent totals', () => {
  const reading = contextUsage(session, { ...detail, categories })
  assert.equal(reading?.fraction, 0.5)
  assert.equal(reading?.estimated, true)
  assert.deepEqual(reading?.parts.map(p => p.amount), [80, 10, 10])
  const fallback = contextUsage(session, { ...detail, categories: { ...categories, tools: 999 } })
  assert.deepEqual(fallback?.parts, [
    { key: 'cached', amount: 60 }, { key: 'fresh', amount: 20 },
    { key: 'reasoning', amount: 12 }, { key: 'reply', amount: 8 },
  ])
  assert.equal(fallback?.estimated, false)
  assert.deepEqual(contextUsage({ ...session, contextUsed: 99 }, detail)?.parts, [])
  const native = { nativeUsed: 50, nativeSize: 100 } as Dashboard
  assert.equal(contextUsage(undefined, undefined, native)?.fraction, 0.5)
  assert.equal(contextUsage(undefined, detail, native)?.limit, undefined)
  assert.equal(contextUsage(), undefined)
  const changed={sessionModel:'other/sample',modelWindow:500} as Dashboard
  assert.equal(contextUsage(session,detail,changed)?.fraction,0.2)
  assert.equal(contextUsage(session,detail,{...changed,modelWindow:undefined})?.limit,undefined)
})

test('speed averages weight actual time, include only visible output when measured, and keep missing samples as gaps', () => {
  const slow = { ...call, at: 124, speed: 4, visibleOnly: true, generationMs: 2000 }
  const fast = { ...call, at: 125, speed: 20, generationMs: 1000, input: 20, cached: 0 }
  const chart = recentChart([slow, call, fast])
  assert.equal(chart.rate, (8 + 20) / 3)
  assert.equal(chart.hit, 120 / 180)
  assert.deepEqual(chart.speeds, [0.2, null, 1])
  assert.deepEqual(chart.hits, [0.75, 0.75, 0])
  assert.equal(recentChart([fast, ...Array(20).fill(call)]).rate, undefined)
  const summary = { ...call, samples: 3, requests: 8, speed: 10 }
  assert.equal(speedReading(session, { ...detail, summary, recent: [fast] }).delta, 100)
  assert.equal(speedReading(session, { ...detail, summary, recent: [slow] }).delta, undefined)
  const fallback = speedReading({ ...session, tokensPerSecond: 5 }, { ...detail, summary })
  assert.equal(fallback.source, 'turnRate')
  assert.equal(speedReading({ ...session,tokensPerSecond:5 },undefined,'other/sample').rate,undefined)
  assert.equal(fallback.delta, undefined)
})

test('popover stays inside the window and uses a sheet when the composer leaves no space above it', () => {
  const trigger = { x: 900, y: 600, width: 90 }
  const rect = placement(trigger, 1000, 700)!
  assert.ok(rect.left >= 0 && rect.left + rect.width <= 1000)
  assert.ok(rect.maxHeight + rect.bottom <= 700)
  assert.equal(placement({ ...trigger, y: 100 }, 1000, 700), undefined)
  assert.equal(placement(trigger, 260, 700), undefined)
})
