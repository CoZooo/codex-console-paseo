import { Icon } from '@getpaseo/plugin/client/ui'
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { accountName, providerName, useFormat } from '../format.ts'
import { ui, useTheme } from '../ui.tsx'
import { Chart } from './Chart.tsx'
import type { Readout } from './index.tsx'
import { speedReading } from './model.ts'
import { Caption, Divider, Metric, Panel, useNumbers } from './parts.tsx'

function Records({ view }: { view: Readout }) {
  const { c, small } = useTheme()
  const { t, locale, tokens, pct, format, relative } = useNumbers()
  const { planName } = useFormat()
  const [more, setMore] = useState(false)
  const { dashboard, detail, session, open } = view
  const latest = detail?.recent.at(-1)
  const amounts = detail?.summary ?? session
  if (!amounts) return null
  const { requests, input, cached, output, reasoning } = amounts
  const account = dashboard?.accounts.find(a => a.id === (dashboard.lastAccountId ?? dashboard.activeId))
  const provider = providerName(latest?.provider ?? session?.provider)
  const cost = session?.cost?.toLocaleString(locale, {
    style: 'currency', currency: 'USD', maximumFractionDigits: session.cost < 0.01 ? 6 : 2,
  })
  return <>
    <Divider />
    <View style={{ gap: 8 }}>
      <Caption>{t('thisChat')}</Caption>
      {requests != null ? <Metric label={t('requests')} value={t('calls', { n: format(requests) })} /> : null}
      <Metric label={t('tokens')} value={tokens(input + output)} note={input ? t('cachePct', { pct: pct(cached / input) }) : undefined} />
      {cost ? <Metric label={t('billCost')} value={cost} note={session?.unpricedTokens ? t('partialCost') : undefined} /> : null}
      {session?.unpricedTokens ? <Pressable accessibilityRole="button" onPress={() => open('pricing')}
        style={{ ...ui.row, alignSelf: 'flex-end', minHeight: 24 }}>
        <Text style={{ color: c.accent, fontSize: small }}>{t('goPricing')}</Text>
        <Icon name="ArrowUpRight" size={13} color={c.accent} />
      </Pressable> : null}
      {latest?.input ? <Metric label={t('cache')} note={relative(latest.at)}
        value={latest.cached ? t('hit', { pct: pct(latest.cached / latest.input) }) : t('miss')} /> : null}
      {account && dashboard ? <Metric label={t(dashboard.lastAccountId ? 'lastAccount' : 'activeAccount')}
        value={planName(account.plan) ?? ''} note={accountName(account, dashboard.accounts)} /> : null}
    </View>
    <Divider />
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: more }} onPress={() => setMore(v => !v)}
      style={{ ...ui.row, minHeight: 24 }}>
      <Icon name={more ? 'ChevronDown' : 'ChevronRight'} color={c.foregroundMuted} size={14} />
      <Text style={{ ...ui.grow, color: c.foreground, fontSize: small, fontWeight: '600' }}>{t('more')}</Text>
      <Text style={{ color: c.foregroundMuted, fontSize: small }}>{t(more ? 'collapse' : 'expand')}</Text>
    </Pressable>
    {more ? <View style={{ gap: 8 }}>
      {provider ? <Metric label={t('provider')} value={provider} /> : null}
      <Metric label={t('input')} value={format(input)} />
      <Metric label={t('cached')} value={format(cached)} note={input ? pct(cached / input) : undefined} />
      <Metric label={t('fresh')} value={format(input - cached)} />
      <Metric label={t('output')} value={format(output)} />
      <Metric label={t('reasoning')} value={format(reasoning)} note={output ? pct(reasoning / output) : undefined} />
      <Metric label={t('reply')} value={format(output - reasoning)} />
      {detail?.summary ? <Metric label={t('samples')} value={format(detail.summary.samples)} /> : null}
      {detail?.compactions ? <Caption>{t('compactions', { n: format(detail.compactions) })}</Caption> : null}
      {detail?.models.some(m => m.speed != null) ? <>
        <Divider />
        <Caption>{t('models')}</Caption>
        {detail.models.map(m => m.speed != null ? <Metric key={m.model} label={m.model}
          value={t('rate', { value: format(m.speed, 1) })} /> : null)}
      </> : null}
    </View> : null}
  </>
}

function SpeedBody({ view }: { view: Readout }) {
  const { c, small, tiny, large, title } = useTheme()
  const { t, decimal, seconds, format, pct } = useNumbers()
  const { session, detail } = view
  const { rate, source, delta, latest, summary } = speedReading(session, detail)
  const hints = [
    latest && t('outputCount', { n: format(latest.visibleOnly ? latest.output - latest.reasoning : latest.output) }),
    latest?.ttft ? t('firstTime', { value: seconds(latest.ttft) })
      : latest?.turnTtft && t('turnTime', { value: seconds(latest.turnTtft) }),
    latest?.generationMs && t('generation', { value: seconds(latest.generationMs) }),
  ].filter(Boolean)
  const tiles = [
    { title: t('average'), value: summary?.speed != null ? decimal(summary.speed) : undefined, unit: t('rateUnit') },
    { title: t('peak'), value: summary?.peak != null ? decimal(summary.peak) : undefined, unit: t('rateUnit') },
    { title: t('first'), value: summary?.firstToken != null ? seconds(summary.firstToken) : undefined },
  ].filter(tile => tile.value != null)
  return <>
    <View style={{ gap: 5 }}>
      {rate != null ? <>
        <Caption>{t(source)}</Caption>
        <View style={{ ...ui.wrap, alignItems: 'baseline' }}>
          <Text style={{ ...ui.num, fontSize: title * 1.4, fontWeight: '600', color: c.foreground }}>{decimal(rate)}</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: small }}>{t('rateUnit')}</Text>
          {delta != null ? <Text style={{ marginLeft: 'auto', fontWeight: '600', fontSize: small,
            color: delta > 0 ? c.statusSuccess : delta < 0 ? c.statusWarning : c.foregroundMuted }}>
            {delta === 0 ? t('even') : t(delta > 0 ? 'above' : 'below', { pct: pct(Math.abs(delta) / 100) })}
          </Text> : null}
        </View>
      </> : <Caption>{t('noSpeed')}</Caption>}
      {hints.length ? <Text style={{ ...ui.num, fontSize: small, color: c.foregroundMuted }}>{hints.join(' · ')}</Text> : null}
    </View>
    {detail ? <Chart samples={detail.recent} /> : null}
    {tiles.length ? <View style={{ ...ui.row, gap: 6, alignItems: 'stretch' }}>
      {tiles.map(tile => <View key={tile.title} style={{ ...ui.grow, gap: 4, borderWidth: 1, borderRadius: 9, borderColor: c.border, padding: 8 }}>
        <Caption>{tile.title}</Caption>
        <View style={{ ...ui.wrap, alignItems: 'baseline', gap: 3 }}>
          <Text style={{ ...ui.num, fontSize: large, color: c.foreground, fontWeight: '600' }}>{tile.value}</Text>
          {tile.unit ? <Text style={{ fontSize: tiny, color: c.foregroundMuted }}>{tile.unit}</Text> : null}
        </View>
      </View>)}
    </View> : null}
    <Records view={view} />
  </>
}

export function Speed({ view }: { view: Readout }) {
  const { c, small } = useTheme()
  const { t, format } = useNumbers()
  const { session, detail, status, sheet, bill, refresh, open } = view
  const { rate, latest } = speedReading(session, detail)
  const rateLabel = rate == null ? '' : t('rate', { value: format(rate) })
  const label = rateLabel && latest?.speed == null ? t('avgSpeed', { rate: rateLabel }) : rateLabel
  const shortcut = <Pressable accessibilityRole="button" onPress={() => open('accounts')}
    style={{ ...ui.row, gap: 4, paddingVertical: 5, paddingHorizontal: 9, borderRadius: 8, backgroundColor: c.surface2 }}>
    <Text style={{ fontSize: small, fontWeight: '600', color: c.foreground }}>{t('console')}</Text>
    <Icon name="ArrowUpRight" size={small} color={c.foregroundMuted} />
  </Pressable>
  return <Panel title={t('speed')} icon="Activity" color={c.accent} label={label} caption={status ? t(status) : undefined}
    sheet={sheet} bill={bill} refresh={refresh} at={latest?.at ?? session?.updatedAt} trailing={shortcut}>
    {rate != null || latest || session?.requests ? <SpeedBody view={view} /> : view.empty}
  </Panel>
}
