import { defineTranslations,useRpc,useTranslation,type PluginClientContext,type PluginSurfaceProps } from '@getpaseo/plugin/client'
import { FlatList,TextInput,Select } from '@getpaseo/plugin/client/ui'
import { useState, useContext, useLayoutEffect } from 'react'
import { Text,View,Pressable } from 'react-native'
import { useMutation,useQuery,useQueryClient } from '@tanstack/react-query'
import { dashboardRpc,refreshRpc } from '../shared/contracts.ts'
import { rosterRpc,migrateRpc,workspaceRpc } from '../shared/controls.ts'
import { reopenSessionRpc } from '../shared/switching.ts'
import { accountName } from './format.ts'
import { PageVisible, useDashboard } from './data.ts'
import { Pending,useTheme,Button,Notice,ui } from './ui.tsx'
import en from './locales/management/en.json'
import zh from './locales/management/zh-CN.json'

const labels=defineTranslations({resources:{en,'zh-CN':zh}})

export function SessionManager({host,workspace,focus,navigation}:{
  host:string;workspace?:string;focus?:string;navigation?:PluginSurfaceProps['navigation']
}) {
  const {t}=useTranslation(labels)
  const {c,small,base}=useTheme()
  const list=useRpc(rosterRpc)
  const migrate=useRpc(migrateRpc)
  const save=useRpc(workspaceRpc)
  const reopen=useRpc(reopenSessionRpc)
  const dashboard=useDashboard(host,undefined,30000)
  const cache=useQueryClient()
  const [scope,setScope]=useState(workspace??'')
  const [target,setTarget]=useState('')
  const [filter,setFilter]=useState('')
  const [search,setSearch]=useState('')
  const [selected,setSelected]=useState<string[]>(focus?[focus]:[])
  useLayoutEffect(()=>{
    if(!workspace&&!focus)return
    setScope(workspace??'')
    setSelected(focus?[focus]:[])
    setFilter('')
    setSearch('')
  },[workspace,focus])
  const [single,setSingle]=useState<{agentId:string;choice:string}>()
  const hidden=dashboard.data?.hiddenIds
  useLayoutEffect(()=>{
    if (!hidden?.length) return
    if (hidden.includes(filter)) {
      setFilter('')
      setSelected([])
    }
    if (hidden.includes(target)) {
      setTarget('')
      setSelected([])
    }
    if (single && hidden.includes(single.choice)) setSingle(undefined)
  },[hidden,filter,target,single])
  const key=['codex-console',host,'roster']
  const query=useQuery({queryKey:key,queryFn:()=>list({}),staleTime:15_000,refetchInterval:15_000,enabled:useContext(PageVisible)})
  const invalidate=async()=>{
    await Promise.all([cache.invalidateQueries({queryKey:key}),
      cache.invalidateQueries({queryKey:['codex-console',host,'accounts']})])
  }
  const change=useMutation({
    mutationFn:migrate,
    onSuccess:async r=>{setSelected(r.skipped);await invalidate()},
  })
  const setDefault=useMutation({mutationFn:save,onSuccess:invalidate})
  const launch=useMutation({
    mutationFn:reopen,
    onSuccess:async result=>{
      if(result.status==='applied') setSingle(undefined)
      await invalidate()
    },
  })
  if(query.isPending||dashboard.isPending)return <Pending />
  const data=dashboard.data
  const roster=query.data
  if(!data||!roster) return <Button label={t('refresh')} onPress={()=>{void query.refetch();void dashboard.refetch()}} />
  const spaces=roster.workspaces
  const current=spaces.find(w=>w.id===scope)
  const sessions=roster.sessions
  const locked=change.isPending||setDefault.isPending||launch.isPending
  const names=new Map(data.accounts.map(a=>[a.id,accountName(a,data.accounts)]))
  for (const id of hidden??[]) names.set(id,t('hiddenAccount'))
  const name=(id:string)=>id==='auto'?t('automatic'):id==='gateway'?t('system'):id==='default'?t('inherit'):names.get(id)??t('unavailable')
  const items=data.accounts.filter(a=>a.status==='ready').map(a=>({label:name(a.id),value:a.id}))
  const options=[{label:t('inherit'),value:'default'},...(data.rotation?[{label:t('automatic'),value:'auto'}]:[]),...items]
  const accountFilter=[{label:t('all'),value:'*'},{label:t('system'),value:'gateway'},...data.accounts.map(a=>({value:a.id,label:name(a.id)}))]
  const shown=sessions.filter(s=>(!scope||scope===s.workspaceId)&&(!filter||filter===s.accountId||(!s.managed&&filter==='gateway'))&&
    [s.workspace,s.title].some(v=>v.toLowerCase().includes(search.trim().toLowerCase())))
  const eligible=shown.filter(s=>s.managed)
  const ids=eligible.filter(s=>selected.includes(s.id)).map(s=>s.id)
  const result=change.data
  const reset=()=>{setSelected([]);change.reset();setSingle(undefined);launch.reset()}
  const labelStyle={color:c.foregroundMuted,fontSize:small}
  return <FlatList style={ui.grow} data={shown} keyExtractor={s=>s.id}
    keyboardShouldPersistTaps="handled" contentContainerStyle={{gap:10,paddingBottom:20}}
    ListHeaderComponent={<View style={{gap:12}}>
      <View style={ui.wrap}>
        <Select title={t('allWorkspaces')} icon="Folders" value={scope||'*'}
          options={[{label:t('allWorkspaces'),value:'*'},...spaces.map(w=>({label:w.title,value:w.id}))]}
          onValueChange={({value})=>{setScope(value==='*'?'':value);reset()}}/>
        <Select title={t('filterAccount')} icon="UserRound" value={filter||'*'} options={accountFilter}
          onValueChange={({value})=>{setFilter(value==='*'?'':value);reset()}}/>
        <Button compact icon="RefreshCw" label={t('refresh')} busy={query.isFetching} onPress={()=>void query.refetch()} />
      </View>
      <TextInput autoCapitalize="none" value={search} placeholderTextColor={c.foregroundMuted} accessibilityLabel={t('search')}
        onChangeText={v=>{setSearch(v);reset()}} placeholder={t('search')}
        style={{fontSize:base,padding:9,color:c.foreground,borderColor:c.border,borderWidth:1,borderRadius:8}}/>
      {data.enabled?<View style={{...ui.panel,backgroundColor:c.surface1,borderColor:c.border}}>
        {current?<View style={{gap:8}}>
          <View style={ui.wrap}>
            <Text style={labelStyle}>{t('workspace')}</Text>
            <Select title={t('workspace')} icon="Folders" value={current.choice}
              options={hidden?.includes(current.choice) ? [{value:current.choice,label:t('hiddenAccount')},...options] : options}
              onValueChange={({value})=>{if(value!==current.choice)setDefault.mutate({workspaceId:current.id,choice:value})}}/>
          </View>
          <Notice>{t('hint')}</Notice>
        </View>:null}
        <View style={ui.wrap}>
          <Button compact label={ids.length?t('clear'):t('selectAll')} disabled={locked||!eligible.length}
            onPress={()=>setSelected(ids.length?[]:eligible.slice(0,100).map(a=>a.id))}/>
          <Text style={labelStyle}>{t('selected',{n:ids.length})}</Text>
        </View>
        {ids.length?<View style={{gap:8}}>
          <View style={ui.wrap}>
            <Select title={t('target')} icon="ArrowLeftRight" value={target||'default'}
              options={[...options.map(a=>a.value==='default'?{...a,label:t('default')}:a),{label:t('restore'),value:'gateway'}]}
              onValueChange={({value})=>setTarget(value)}/>
            <Button primary label={t('apply',{n:ids.length})} busy={locked} onPress={()=>change.mutate({agents:ids,choice:target||'default'})}/>
          </View>
          <Notice>{t('impact')}</Notice>
        </View>:null}
        {result?<Notice warning={!!result.skipped.length}>{t('result',{applied:result.applied.length,queued:result.queued.length,skipped:result.skipped.length})}</Notice>:null}
      </View>:<Notice>{t('disabled')}</Notice>}
      {query.isError||change.isError||setDefault.isError?<Notice warning>{t('failure')}</Notice>:null}
      {launch.isError?<Notice warning>{t('failure')}</Notice>:launch.data?
        <Notice warning={launch.data.status!=='applied'}>{t(`launch.${launch.data.status}`)}</Notice>:null}
    </View>}
    ListEmptyComponent={<Notice>{t('none')}</Notice>}
    renderItem={({item:s})=>{
      const checked=ids.includes(s.id)
      const canChoose=s.managed&&data.enabled
      return <View style={{...ui.panel,backgroundColor:c.surface1,borderColor:checked?c.accent:c.border}}>
        <View style={ui.row}>
          <Pressable accessibilityRole="checkbox" accessibilityState={{checked,disabled:!canChoose}}
            disabled={locked||!canChoose||(!checked&&ids.length>=100)} style={{...ui.grow,gap:4}}
            onPress={()=>setSelected(checked?ids.filter(id=>id!==s.id):[...ids,s.id])}>
            <Text style={{color:c.foreground,fontWeight:'600',fontSize:base}} numberOfLines={2}>{canChoose?(checked?'☑ ':'☐ '):''}{s.title}</Text>
            <Text numberOfLines={1} style={labelStyle}>{s.workspace} · {t(s.running?'running':'idle')}</Text>
          </Pressable>
          {navigation?<Button compact icon="ArrowUpRight" label={t('go')} onPress={()=>navigation.openAgent({agentId:s.id,serverId:host})}/>:null}
        </View>
        <Text style={labelStyle}>{t('current')} · {s.managed?name(s.accountId??s.selected):[t('system'),s.accountId&&name(s.accountId)].filter(Boolean).join(' · ')}</Text>
        {!s.pending && !s.running ? single?.agentId===s.id ? <View style={{gap:8}}>
          <Notice>{t(single.choice==='gateway'?'launch.originalHint':'launch.hint')}</Notice>
          <View style={ui.wrap}>
            {single.choice!=='gateway' ? <Select title={t('launch.choose')} icon="UserRound" options={items}
              value={single.choice||'*'} onValueChange={({value})=>setSingle({agentId:s.id,choice:value})}/>:null}
            <Button compact primary label={t('launch.confirm')} busy={launch.isPending}
              disabled={locked||!single.choice||(single.choice!=='gateway'&&(!data.enabled||!data.proxy||!items.some(i=>i.value===single.choice)))}
              onPress={()=>launch.mutate(single)}/>
            <Button compact label={t('launch.dismiss')} disabled={locked} onPress={()=>setSingle(undefined)}/>
          </View>
        </View>:<View style={ui.wrap}>
          {!s.managed&&data.enabled&&items.length>0?<Button compact icon="UserRound" label={t('launch.choose')}
            disabled={locked||!data.proxy} onPress={()=>{launch.reset();setSingle({agentId:s.id,choice:items[0].value})}}/>:null}
          <Button compact icon="RefreshCw" disabled={locked} label={t('launch.original')}
            onPress={()=>{launch.reset();setSingle({agentId:s.id,choice:'gateway'})}}/>
        </View>:null}
        {s.pending?<View style={ui.wrap}>
          <Text style={{color:c.accent,fontSize:small}}>{t('pending',{name:name(s.pending)})}</Text>
          <Button compact label={t('cancel')} disabled={locked} onPress={()=>change.mutate({agents:[s.id],choice:'cancel'})}/>
        </View>:null}
      </View>
    }}/>
}

export function registerCommands(client:PluginClientContext) {
  const items=[
    client.addCommandCenterItem({id:'manage',title:labels.message('shortcut'),icon:'Users',context:'workspace',
      onSelect:({openScreen,workspace})=>openScreen({screenId:'console',params:{tab:'sessions',workspace:workspace.id}})}),
    client.addCommandCenterItem({id:'refresh',title:labels.message('refreshQuota'),icon:'RefreshCw',context:'global',
      async onSelect({rpc,openScreen}) {
        try {await rpc(refreshRpc,{})} finally {openScreen({screenId:'console',params:{tab:'accounts'}})}
      }}),
    client.addSlashCommand({name:'account',description:labels.message('account'),argumentHint:labels.message('args'),context:'agent',
      async onSubmit({rpc,openScreen,agent,args,workspace}) {
        const open=()=>openScreen({screenId:'console',params:{tab:'sessions',agent:agent.id,workspace:workspace.id}})
        if(!args.trim())return open()
        const data=await rpc(dashboardRpc,{agentId:agent.id})
        if(!data.managed)return open()
        const term=args.trim().toLowerCase()
        const matching=data.accounts.filter(a=>[a.note,a.email,a.label,accountName(a,data.accounts)].some(v=>v?.toLowerCase()===term))
        const choice=['auto','default','gateway','cancel'].includes(term)?term:matching.length===1?matching[0].id:null
        if (!choice)throw new Error(client.i18n.t(labels,'accountNotFound'))
        const result=await rpc(migrateRpc,{agents:[agent.id],choice})
        if(result.skipped.length)throw new Error(client.i18n.t(labels,'failure'))
        open()
      }}),
    client.addSlashCommand({name:'codex-usage',description:labels.message('usage'),argumentHint:labels.message('emptyArgs'),context:'agent',
      async onSubmit({rpc,openScreen,agent}){
        const data=await rpc(dashboardRpc,{agentId:agent.id})
        openScreen({screenId:'console',params:{tab:'stats',...(data.threadId?{thread:data.threadId}:{})}})
      }}),
  ]
  return ()=>items.forEach(remove=>remove())
}
