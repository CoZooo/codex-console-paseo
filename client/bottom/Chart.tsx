import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { Sample } from '../../shared/telemetry.ts'
import { ui, useTheme } from '../ui.tsx'
import { recentChart } from './model.ts'
import { Caption, useNumbers } from './parts.tsx'

export function Chart({ samples }: { samples: Sample[] }) {
  const { t, locale, pct, format, decimal } = useNumbers()
  const { c, tiny } = useTheme()
  const [width, setWidth] = useState(0)
  const [selected, setSelected] = useState<number>()
  const { calls, rate, hit, speeds, hits } = recentChart(samples)
  const visible = calls.some(s => s.speed != null && s.visibleOnly)
  const series = [
    { label: t(visible ? 'recentVisible' : 'rateLegend'), color: c.accent, values: speeds },
    { label: t('cacheLegend'), color: c.foregroundMuted, values: hits },
  ].filter(line => line.values.some(n => n != null))
  if (!series.length || calls.length < 2) return null
  const summary = [
    rate != null && t('avgSpeed', { rate: t('rate', { value: decimal(rate) }) }),
    hit != null && t('cachePct', { pct: pct(hit) }),
  ].filter(Boolean).join(' · ')
  const describe = (s: Sample) => [
    new Date(s.at).toLocaleTimeString(locale, { hour12: false }),
    s.speed != null && t('rate', { value: decimal(s.speed) }),
    s.input > 0 && t('cachePct', { pct: pct(s.cached / s.input) }),
  ].filter(Boolean).join(' · ')
  const active = selected == null ? -1 : calls.findIndex(x => x.at === selected)
  const focus = active < 0 ? calls.length - 1 : active
  const step = (width - 14) / (calls.length - 1)
  const height = 70
  return <View style={{ ...ui.panel, gap: 8, padding: 10, backgroundColor: c.surface1, borderColor: c.border }}>
    <View style={ui.wrap}>
      <Caption>{t('lastCalls', { n: format(calls.length) })}</Caption>
      <Text style={{ ...ui.num, fontSize: tiny, color: c.foregroundMuted, marginLeft: 'auto' }}>
        {active < 0 ? summary : describe(calls[active])}
      </Text>
    </View>
    <View onLayout={e => setWidth(Math.round(e.nativeEvent.layout.width))} style={{ height: height + 14 }}>
      {[0.25, 0.5, 0.75].map(n => <View key={n}
        style={{ position: 'absolute', top: 7 + n * height, left: 0, right: 0, height: 1, backgroundColor: c.border }} />)}
      {step > 0 ? series.map(({ color, label, values }) => <View key={label} pointerEvents="none"
        style={{ position: 'absolute', top: 0, left: 0 }}>
        {values.map((value, i) => {
          if (value == null) return null
          const x = 7 + i * step, y = 7 + height * (1 - value)
          const prev = values[i - 1]
          const rise = prev == null ? 0 : height * (prev - value)
          const length = Math.hypot(step, rise)
          const radius = focus === i ? 3.5 : 1
          return <View key={i} style={{ position: 'absolute', top: y, left: x }}>
            {prev != null ? <View style={{ position: 'absolute', top: -rise / 2 - 1, left: -(step + length) / 2,
              width: length, height: 2, backgroundColor: color, transform: [{ rotate: Math.atan2(rise, step) + 'rad' }] }} /> : null}
            {focus === i ? <View style={{ position: 'absolute', backgroundColor: color, opacity: 0.15,
              width: 14, height: 14, top: -7, left: -7, borderRadius: 7 }} /> : null}
            <View style={{ position: 'absolute', backgroundColor: color, borderRadius: radius, top: -radius, left: -radius,
              height: 2 * radius, width: 2 * radius }} />
          </View>
        })}
      </View>) : null}
      {step > 0 ? calls.map((s, i) => <Pressable key={i} accessibilityRole="button" accessibilityLabel={describe(s)}
        accessibilityState={{ selected: i === active }} onPress={() => setSelected(i === active ? undefined : s.at)}
        onHoverIn={() => setSelected(s.at)} onHoverOut={() => setSelected(undefined)}
        onFocus={() => setSelected(s.at)} onBlur={() => setSelected(undefined)}
        style={{ position: 'absolute', top: 0, bottom: 0, left: Math.max(0, 7 + (i - 0.5) * step),
          right: Math.max(0, width - 7 - (i + 0.5) * step) }} />) : null}
    </View>
    <View style={{ ...ui.wrap, gap: 14 }}>
      {series.map(({ color, label }) => <View key={label} style={{ ...ui.row, gap: 5 }}>
        <View style={{ width: 13, height: 2.5, borderRadius: 2, backgroundColor: color }} />
        <Text style={{ fontSize: tiny, color: c.foregroundMuted }}>{label}</Text>
      </View>)}
    </View>
  </View>
}
