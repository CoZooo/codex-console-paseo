import {
  useAgent, useComposer, useTranslation, type PluginClientContext, type PluginComposerItemProps,
} from '@getpaseo/plugin/client'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { composerAgentKey } from '../../shared/controls.ts'
import { reportModel } from '../../shared/pricing.ts'
import type { Telemetry } from '../../shared/telemetry.ts'
import type { Dashboard, SessionStat } from '../../shared/types.ts'
import { consoleTheme, useAppearance } from '../appearance.tsx'
import { useDashboard, useStats } from '../data.ts'
import { Button, ConsoleTheme, Notice, Pending } from '../ui.tsx'
import { useTelemetry } from '../useTelemetry.ts'
import { Context } from './Context.tsx'
import { Speed } from './Speed.tsx'
import { messages } from './messages.ts'

type Props = PluginComposerItemProps & { openScreen: PluginClientContext['openScreen'] }
type Kind = 'context' | 'speed'

export type Readout = {
  dashboard?: Dashboard; session?: SessionStat; detail?: Telemetry; model?: string; route?: string
  status: 'idle' | 'running' | 'error' | 'initializing' | 'closed' | null
  sheet: boolean; empty: ReactNode; refresh: () => void
  bill?: () => void; open: (tab: 'stats' | 'pricing' | 'accounts') => void
}

function ReadoutItem({ host, layout, openScreen, agentId, model, kind, showNative }: Props & {
  agentId: string; model: string | null; kind: Kind; showNative: boolean
}) {
  const { t } = useTranslation(messages)
  const status = useAgent(agentId, agent => agent.hostId === host.id && agent.provider === 'codex' ? agent.status : null)
  const running = status === 'running'
  const wasRunning = useRef(running)
  const [revision, setRevision] = useState(0)
  const dashboard = useDashboard(host.id, agentId, 30_000, false, model)
  const thread = dashboard.data?.threadId
  const visible = kind === 'speed' || showNative || !dashboard.data?.nativeContext
  const stats = useStats(host.id, thread, !!thread && visible)
  const telemetry = useTelemetry(host.id, { threadId: thread, route:kind==='speed' && model ? model : undefined }, !!thread && visible)
  const session = thread ? stats.data?.sessions.find(s => s.threadId === thread) : undefined
  const detail = thread ? telemetry.data : undefined
  const { refetch: readDashboard } = dashboard
  const { refetch: readStats } = stats
  const { refetch: readTelemetry } = telemetry
  const refresh = useCallback(() => {
    void readDashboard({ cancelRefetch: false })
    if (thread && visible) {
      void readStats({ cancelRefetch: false })
      void readTelemetry({ cancelRefetch: false })
    }
  }, [thread, visible, readDashboard, readStats, readTelemetry])
  useEffect(() => {
    if (wasRunning.current && !running) refresh()
    wasRunning.current = running
  }, [running, refresh])
  if (!visible) return null
  const open: Readout['open'] = tab => {
    setRevision(n => n + 1)
    openScreen({ screenId: 'console', params: tab === 'stats' && thread ? { tab, thread } : { tab } })
  }
  const pending = dashboard.isPending || !!thread && (stats.isPending || telemetry.isPending)
  const failed = dashboard.isError || !!thread && (stats.isError || telemetry.isError)
  const name = model ?? dashboard.data?.sessionModel ?? detail?.recent.at(-1)?.model ?? session?.model
  const view: Readout = {
    dashboard: dashboard.data, session, detail, status, model: name && name !== 'unknown' ? reportModel(name) : undefined,
    route: model ?? undefined,
    sheet: layout.compact || layout.platform !== 'web', refresh, open, bill: thread ? () => open('stats') : undefined,
    empty: pending ? <Pending /> : failed ? <View style={{ gap: 8 }}>
      <Notice warning>{t('failure')}</Notice>
      <Button compact label={t('retry')} icon="RefreshCw" onPress={refresh} />
    </View> : <Notice>{t('noCalls')}</Notice>,
  }
  return kind === 'context' ? <Context key={revision} view={view} /> : <Speed key={revision} view={view} />
}

function Item({ kind, ...props }: Props & { kind: Kind }) {
  const { context, agent } = useComposer()
  const appearance = useAppearance(props.host.id)
  const agentId = agent.metadata[composerAgentKey]
  if (context !== 'agent' || agent.provider !== 'codex' || typeof agentId !== 'string' || !agentId ||
      !(kind === 'speed' ? appearance.showSpeed : appearance.showContext)) return null
  return <ConsoleTheme.Provider value={consoleTheme(props.theme, appearance.theme)}>
    <ReadoutItem {...props} key={JSON.stringify([props.host.id,agentId,agent.model])} kind={kind} agentId={agentId}
      model={agent.model} showNative={appearance.showWhenNative} />
  </ConsoleTheme.Provider>
}

export function ContextItem(props: Props) {
  return <Item {...props} kind="context" />
}

export function SpeedItem(props: Props) {
  return <Item {...props} kind="speed" />
}

export function registerBottom(client: PluginClientContext) {
  const openScreen: PluginClientContext['openScreen'] = input => client.openScreen(input)
  const speed = client.addComposerItem({ id: 'speed', Component: props => <SpeedItem {...props} openScreen={openScreen} /> })
  const context = client.addComposerItem({ id: 'context', Component: props => <ContextItem {...props} openScreen={openScreen} /> })
  return () => { speed(); context() }
}
