import { messages } from './messages.ts'
import { useAgent, useTranslation, type PluginAgentPanelProps } from '@getpaseo/plugin/client'
import { Icon, ScrollView } from '@getpaseo/plugin/client/ui'
import { Text, View } from 'react-native'
import { useDashboard, useStats } from './data.ts'
import { currentAccount,SessionQuota } from './sessionQuota.tsx'
import { useTelemetry } from './useTelemetry.ts'
import { ContextBody, LastCompaction } from './bottom/Context.tsx'
import { useNumbers } from './bottom/parts.tsx'
import { contextUsage } from './bottom/model.ts'
import { reportModel } from '../shared/pricing.ts'
import { providerName, useFormat } from './format.ts'
import { Button, ConsoleTheme, Notice, ui, Pending, useTheme } from './ui.tsx'

function Detail({host, params, openScreen}: PluginAgentPanelProps) {
  const {t} = useTranslation(messages)
  const {stamp, tokens, modelName} = useFormat()
  const {pct} = useNumbers()
  const {c,base,small} = useTheme()
  const provider = useAgent(params.agentId, a => a.provider)
  const selected = useAgent(params.agentId, a => a.model)
  const dashboard = useDashboard(host.id,params.agentId,30000,false,selected)
  const id = dashboard.data?.threadId
  const {data:telemetry}=useTelemetry(host.id,{threadId:id},!!id)
  const stats = useStats(host.id,id,!!id)
  if (provider && provider !== 'codex') return <Notice>{t('selectCodex')}</Notice>
  if (dashboard.isPending || (id && stats.isPending)) return <Pending />
  if (dashboard.isError || stats.isError) return <Button label={t('retry')} onPress={() => {
    void dashboard.refetch()
    if (id) void stats.refetch()
  }} />
  const session = id ? stats.data?.sessions.find(item => item.threadId === id) : undefined
  const active=currentAccount(dashboard.data)
  const quota=active?<SessionQuota host={host.id} data={dashboard.data}
    openUsage={()=>openScreen({screenId:'console',params:{tab:'stats',account:active.id}})}/>:null
  const usage = contextUsage(session,telemetry,dashboard.data)
  const context=usage?<View style={{...ui.panel,backgroundColor:c.surface1,borderColor:c.border}}>
    <View style={ui.row}>
      <Text style={{...ui.grow,color:c.foreground,fontWeight:'600',fontSize:base}}>{t('context')}</Text>
      {usage.fraction!=null?<Text style={{...ui.num,color:c.foreground,fontWeight:'600'}}>{pct(usage.fraction)}</Text>:null}
    </View>
    <ContextBody usage={usage} detail={telemetry}/>
  </View>:telemetry?.lastCompaction?<LastCompaction detail={telemetry}/>:null
  if (!session) return <ScrollView contentContainerStyle={{gap:18}}>{quota}{context}{!context?<Notice>{t('noSessions')}</Notice>:null}</ScrollView>
  const children = stats.data?.sessions.filter(s => s.parentId === id) ?? []
  const details = [
    [t('input'),tokens(session.input)],[t('cached'),tokens(session.cached)],
    [t('output'),tokens(session.output)],[t('reasoning'),tokens(session.reasoning)],
  ]
  return <ScrollView contentContainerStyle={{gap:18}}>
    <View style={{gap:5}}>
      <Text selectable style={{color:c.foreground,fontSize:base,fontWeight:'600'}}>{modelName(reportModel(selected||session.model))}</Text>
      <Text style={{color:c.foregroundMuted,fontSize:small}}>
        {[(!selected||session.model===selected)&&providerName(session.provider),stamp(session.updatedAt),
          (!selected||session.model===selected)&&session.tokensPerSecond && t('speed',{speed:session.tokensPerSecond})].filter(Boolean).join(' · ')}
      </Text>
    </View>
    {quota}
    {context}
    <View style={{...ui.panel,borderColor:c.border,backgroundColor:c.surface1}}>
      <Text style={{color:c.foreground,fontWeight:'600',fontSize:base}}>{t('monthly',{n:tokens(session.input+session.output)})}</Text>
      {details.map(([label,value]) => <View key={label} style={ui.row}>
        <Text style={{...ui.grow,color:c.foregroundMuted,fontSize:small}}>{label}</Text>
        <Text style={{...ui.num,color:c.foreground,fontSize:base}}>{value}</Text>
      </View>)}
    </View>
    {children.length ? <View style={{gap:10}}>
      <Text style={{color:c.foreground,fontSize:base,fontWeight:'600'}}>{t('agents')}</Text>
      {children.map(child => <View key={child.threadId} style={ui.row}>
        <Icon name="GitBranch" size={15} color={c.foregroundMuted}/>
        <Text style={{...ui.grow,color:c.foreground,fontSize:small}}>{modelName(child.model)} · {child.threadId.slice(-6)}</Text>
        <Text style={{...ui.num,color:c.foregroundMuted,fontSize:small}}>{tokens(child.input+child.output)}</Text>
      </View>)}
    </View> : null}
    {session.files.length ? <View style={{gap:9}}>
      <Text style={{fontSize:base,color:c.foreground,fontWeight:'600'}}>{t('changes')}</Text>
      {session.files.map(file => <View key={file} style={ui.row}>
        <Icon name="FilePenLine" size={15} color={c.foregroundMuted} />
        <Text selectable style={{...ui.grow,fontSize:small,color:c.foreground}}>{file}</Text>
      </View>)}
    </View> : null}
    <Button label={t('viewDetails')} icon="ChartColumn" onPress={() => openScreen({screenId:'console',params:{tab:'stats',thread:session.threadId}})} />
  </ScrollView>
}

export function SessionPanel(props: PluginAgentPanelProps) {
  return <ConsoleTheme.Provider value={props.theme}>
    <View style={{...ui.grow,padding:14,backgroundColor:props.theme.colors.surface0}}><Detail {...props} /></View>
  </ConsoleTheme.Provider>
}
