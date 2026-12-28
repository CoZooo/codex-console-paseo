import type { Sample, Telemetry } from '../../shared/telemetry.ts'
import type { Dashboard, SessionStat } from '../../shared/types.ts'

const categoryKeys = ['messages', 'tools', 'paseo', 'skills', 'system', 'rules', 'mcp', 'agents', 'other'] as const
type Category = (typeof categoryKeys)[number] | 'fresh' | 'cached' | 'reply' | 'reasoning'
type Part = { key: Category; amount: number }

export function contextUsage(session?: SessionStat, detail?: Telemetry, dashboard?: Dashboard) {
  const snapshot = detail?.context
  const used = session?.contextUsed ?? (snapshot && snapshot.input + snapshot.output) ?? dashboard?.nativeUsed
  if (used == null) return
  const switched=dashboard?.sessionModel && session?.model && dashboard.sessionModel!==session.model
  const live=dashboard?.nativeUsed===used ? dashboard?.nativeSize : undefined
  const limit = switched ? dashboard?.modelWindow : session?.contextSize || live || dashboard?.modelWindow
  const fraction = limit ? used / limit : undefined
  let parts: Part[] = []
  let estimated = false
  if (snapshot && snapshot.input + snapshot.output === used) {
    const categories = detail?.categories
    if (categories) {
      parts = categoryKeys.map(key => ({ key, amount: categories[key] })).filter(p => p.amount > 0)
      estimated = parts.length > 0 && parts.reduce((n, p) => n + p.amount, 0) === used
    }
    if (!estimated) {
      const { input, cached, output, reasoning } = snapshot
      const breakdown: Part[] = [
        { key: 'fresh', amount: input - cached }, { key: 'cached', amount: cached },
        { key: 'reply', amount: output - reasoning }, { key: 'reasoning', amount: reasoning },
      ]
      parts = breakdown.some(p => p.amount < 0) ? [] : breakdown.filter(p => p.amount > 0)
    }
  }
  return { used, limit, fraction, estimated, parts: parts.sort((a, b) => b.amount - a.amount) }
}

export function recentChart(samples: Sample[]) {
  const calls = samples.slice(-20)
  let total = 0, cached = 0, emitted = 0, ms = 0, peak = 0
  for (const s of calls) {
    total += s.input
    cached += s.cached
    if (s.speed != null && s.generationMs) {
      emitted += s.visibleOnly ? s.output - s.reasoning : s.output
      ms += s.generationMs
    }
    peak = Math.max(peak, s.speed ?? 0)
  }
  return {
    calls, peak, rate: ms ? emitted * 1000 / ms : undefined, hit: total ? cached / total : undefined,
    speeds: calls.map(s => s.speed != null && peak ? s.speed / peak : null),
    hits: calls.map(s => s.input ? s.cached / s.input : null),
  }
}

export function speedReading(session?: SessionStat, detail?: Telemetry, route?:string) {
  const latest = detail?.recent.at(-1)
  const summary = detail?.summary
  const turn = !route || route===session?.model ? session?.tokensPerSecond : undefined
  const rate = latest?.speed ?? turn ?? summary?.speed
  const delta = latest?.speed != null && summary?.speed && summary.samples > 1 &&
    !!summary.visibleOnly === !!latest.visibleOnly
    ? Math.round(100 * (latest.speed - summary.speed) / summary.speed) : undefined
  const source = latest?.speed != null ? latest.visibleOnly ? 'visible' : 'latest'
    : turn != null ? 'turnRate' : 'meanFallback'
  return { latest, summary, rate, source, delta } as const
}

export type Anchor = { x: number; y: number; width: number }
export function placement(anchor: Anchor, width: number, height: number) {
  const inset = 8
  const size = Math.min(356, width - inset * 2)
  if (anchor.y < 200 || anchor.y > height || size < 280) return
  const x = anchor.x + size + inset <= width ? anchor.x : anchor.x + anchor.width - size
  return {
    width: size, left: Math.max(inset, Math.min(x, width - size - inset)),
    bottom: height - anchor.y + inset, maxHeight: anchor.y - inset * 2,
  }
}
