import { Text, View } from 'react-native'
import type { Telemetry } from '../../shared/telemetry.ts'
import { ui, useTheme } from '../ui.tsx'
import { Caption, Divider, Metric, Panel, useNumbers } from './parts.tsx'
import { contextUsage } from './model.ts'
import type { Readout } from './index.tsx'

type Usage = NonNullable<ReturnType<typeof contextUsage>>

export function LastCompaction({ detail }: { detail: Telemetry }) {
  const { t, format } = useNumbers()
  if (!detail.lastCompaction) return null
  const { calls, turns } = detail.lastCompaction
  const count = t(calls === 1 ? 'callAgo' : 'callsAgo', { n: format(calls) })
  const value = !calls && !turns ? t('noCallsSince') : turns == null ? count :
    t('compactionAge', { turns: turns ? t(turns === 1 ? 'oneTurn' : 'turns', { n: format(turns) }) : t('thisTurn'), calls: count })
  return <Metric label={t('lastCompact')} value={value} />
}

export function ContextBody({ usage, detail }: { usage: Usage; detail?: Telemetry }) {
  const { c, title, base, small } = useTheme()
  const { t, format, tokens, pct } = useNumbers()
  const { limit, used, parts, estimated } = usage
  const capacity = Math.max(used, limit ?? 0, 1)
  const remaining = limit ? Math.max(0, limit - used) : undefined
  const colors = [c.accent, c.statusWarning, c.statusSuccess, c.foregroundMuted, c.foreground, c.statusDanger]
  return <>
    <View style={{ gap: 8 }}>
      <Caption>{t(limit ? 'usedLimit' : 'used')}</Caption>
      <View style={{ ...ui.row, alignItems: 'baseline' }}>
        <Text selectable style={{ ...ui.num, color: c.foreground, fontSize: title * 1.4, fontWeight: '600' }}>
          {tokens(used)}
        </Text>
        {limit ? <Text style={{ ...ui.num, color: c.foregroundMuted, fontSize: base }}>/ {tokens(limit)}</Text> : null}
      </View>
      {limit || parts.length ? <View style={{ height: 8, overflow: 'hidden', borderRadius: 5, backgroundColor: c.surface2, flexDirection: 'row' }}>
        {(parts.length ? parts : [{ key: 'total', amount: used }]).map(({ key, amount }, i) =>
          <View key={key} style={{ width: `${100 * amount / capacity}%`, backgroundColor: colors[i % colors.length] }} />)}
      </View> : null}
      {detail && detail.compactions > 0 ? <Text style={{ color: c.foregroundMuted, fontSize: small }}>
        {t('compactions', { n: format(detail.compactions) })}
      </Text> : null}
    </View>
    {parts.length || remaining != null ? <>
      <Divider />
      <View style={{ gap: 9 }}>
        {parts.length ? <Caption>{t(estimated ? 'estimates' : 'breakdown')}</Caption> : null}
        {parts.map(({ key, amount }, i) => <Metric key={key} label={t(key)} value={tokens(amount)}
          color={colors[i % colors.length]} note={pct(amount / used)} info={key === 'paseo' ? t('paseoHint') : undefined} />)}
        {remaining != null ? <Metric color={c.border} label={t('remaining')} value={tokens(remaining)} /> : null}
      </View>
    </> : null}
    {detail?.lastCompaction ? <>
      <Divider />
      <LastCompaction detail={detail} />
    </> : null}
  </>
}

export function Context({ view }: { view: Readout }) {
  const { c, base } = useTheme()
  const { t, pct, tokens } = useNumbers()
  const { session, detail, dashboard, sheet, bill, refresh, empty, model } = view
  const usage = contextUsage(session, detail, dashboard)
  const fraction = usage?.fraction
  const color = fraction == null ? c.foregroundMuted : fraction >= 0.85 ? c.statusDanger
    : fraction >= 0.6 ? c.statusWarning : c.accent
  const label = !usage ? '' : fraction == null ? tokens(usage.used)
    : sheet ? pct(fraction) : t('pctUsed', { amount: tokens(usage.used), pct: pct(fraction) })
  return <Panel title={t('context')} icon="Gauge" color={color} label={label} caption={model} sheet={sheet}
    at={detail?.context?.at ?? session?.updatedAt} bill={bill} refresh={refresh}
    trailing={fraction != null ? <Text style={{ ...ui.num, fontSize: base, color, fontWeight: '600' }}>{pct(fraction)}</Text> : null}>
    {usage ? <ContextBody usage={usage} detail={detail} /> : detail?.lastCompaction ? <LastCompaction detail={detail} /> : empty}
  </Panel>
}
