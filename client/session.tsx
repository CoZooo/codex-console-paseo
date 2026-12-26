import { messages } from './messages.ts'
import { useAgent, useTranslation, type PluginAgentPanelProps } from '@getpaseo/plugin/client'
import { Icon, ScrollView } from '@getpaseo/plugin/client/ui'
import { Text, View } from 'react-native'
import { useDashboard, useStats } from './data.ts'
import { providerName, useFormat } from './format.ts'
import { Bar, Button, ConsoleTheme, Notice, ui, Pending, useTheme } from './ui.tsx'

function Detail({host, params, openScreen}: PluginAgentPanelProps) {
  const {t} = useTranslation(messages)
  const {percent, stamp, tokens, modelName} = useFormat()
  const {c,base,small} = useTheme()
  const provider = useAgent(params.agentId, a => a.provider)
  const dashboard = useDashboard(host.id,params.agentId,30000)
  const id = dashboard.data?.threadId
  const stats = useStats(host.id,id,!!id)
  if (provider && provider !== 'codex') return <Notice>{t('selectCodex')}</Notice>
  if (dashboard.isPending || (id && stats.isPending)) return <Pending />
  if (dashboard.isError || stats.isError) return <Button label={t('retry')} onPress={() => {
    void dashboard.refetch()
    if (id) void stats.refetch()
  }} />
  const session = id && stats.data?.sessions.find(item => item.threadId === id)
  if (!session) return <Notice>{t('noSessions')}</Notice>
  const children = stats.data?.sessions.filter(s => s.parentId === id) ?? []
  const context = session.contextUsed && session.contextSize ? 100 * session.contextUsed / session.contextSize : undefined
  const details = [
    [t('input'),tokens(session.input)],[t('cached'),tokens(session.cached)],
    [t('output'),tokens(session.output)],[t('reasoning'),tokens(session.reasoning)],
  ]
  return <ScrollView contentContainerStyle={{gap:18}}>
    <View style={{gap:5}}>
      <Text selectable style={{color:c.foreground,fontSize:base,fontWeight:'600'}}>{modelName(session.model)}</Text>
      <Text style={{color:c.foregroundMuted,fontSize:small}}>
        {[providerName(session.provider),stamp(session.updatedAt),session.tokensPerSecond && t('speed',{speed:session.tokensPerSecond})].filter(Boolean).join(' · ')}
      </Text>
    </View>
    {context != null ? <View style={{gap:7}}>
      <Text style={{color:c.foreground,fontSize:small}}>{t('context')}  {percent(context)}　{tokens(session.contextUsed!)} / {tokens(session.contextSize!)}</Text>
      <Bar value={context} color={context > 85 ? c.statusWarning : c.accent} />
    </View> : null}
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
