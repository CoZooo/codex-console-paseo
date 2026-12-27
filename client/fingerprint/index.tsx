import { useRpc } from '@getpaseo/plugin/client'
import { Icon, ScrollView } from '@getpaseo/plugin/client/ui'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useContext, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { fingerprintRpc, type Command, type Failure, type FingerprintState, type Job } from '../../shared/fingerprint.ts'
import { PageVisible } from '../data.ts'
import { Button, Notice, Pending, ui } from '../ui.tsx'
import { Manual } from './manual.tsx'
import type { Dispatch } from './model.ts'
import { Online } from './online.tsx'
import { Disclosure, Field, spread, useFingerprint } from './parts.tsx'
import { Results, RunState } from './results.tsx'

type Mode='online'|'manual'|'history'
type Controls={state:FingerprintState;dispatch:Dispatch;busy:boolean;pending?:Command['action']}

function Library({state:{bank,updating,bankError},busy,pending,dispatch}:Controls) {
  const {c,t,n,panel,title,caption,line,stamp,locale}=useFingerprint()
  const [open,toggle]=useState(false)
  const [query,find]=useState('')
  const matches=bank?.models.filter(m=>m.toLowerCase().includes(query.toLowerCase().trim()))??[]
  return <View style={{...panel,gap:8}}>
    <View style={spread}>
      <View style={{...ui.row,flexShrink:1}}>
        <Icon name="Database" size={16} color={c.accent}/>
        <View style={{gap:3,flexShrink:1}}>
          <Text style={title}>{t('bank')}</Text>
          <Text style={caption}>{bank?t('bankSummary',{models:n(bank.models.length),samples:n(bank.samples),
            date:new Date(bank.builtAt).toLocaleDateString(locale)}):t('bankNeeded')}</Text>
        </View>
      </View>
      <View style={ui.wrap}>
        {bank?<Disclosure open={open} toggle={()=>toggle(!open)} title={t('browse')}/>:null}
        <Button compact icon={bank?'RefreshCw':'Download'} primary={!bank} busy={updating||pending==='update'}
          label={t(updating?'updating':bank?'update':'download')} disabled={busy} onPress={()=>void dispatch({action:'update'})}/>
      </View>
    </View>
    {!updating&&bankError?<Notice warning>{[t(`failure.${bankError}`),bank&&t('retained')].filter(Boolean).join(' ')}</Notice>:null}
    {open&&bank?<View style={line}>
      <View style={spread}>
        <Text style={caption}>{t('lastChecked',{at:stamp(bank.checkedAt),version:bank.version.slice(0,10)})}</Text>
        <Button compact icon="Download" disabled={busy} label={t('redownload')} onPress={()=>void dispatch({action:'update',force:true})}/>
      </View>
      <Field placeholder={t('searchBank')} value={query} limit={200} change={find}/>
      <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{maxHeight:185}}>
        <View style={ui.wrap}>
          {matches.map(m=><Text key={m} selectable style={{...caption,paddingHorizontal:8,paddingVertical:5,
            backgroundColor:c.surface2,borderRadius:6,color:c.foreground}}>{m}</Text>)}
          {!matches.length?<Text style={caption}>{t('noMatch')}</Text>:null}
        </View>
      </ScrollView>
    </View>:null}
  </View>
}

function History({state,busy,pending,dispatch,edit,host}:Controls&{edit:(job:Job)=>void;host:string}) {
  const {t,c,title,panel,caption,n,stamp}=useFingerprint()
  const [expanded,expand]=useState<string>()
  const [confirm,setConfirm]=useState(false)
  const selected=state.history.find(s=>s.id===expanded)
  const current=expanded&&state.active?.id===expanded?state.active:undefined
  const rpc=useRpc(fingerprintRpc)
  const visible=useContext(PageVisible)
  const detail=useQuery({
    queryKey:['codex-console',host,'fingerprint','detail',selected?.id,selected?.endedAt],
    enabled:visible&&!!selected&&!current,staleTime:30_000,gcTime:60_000,retry:false,
    queryFn:async()=>{
      const job=await rpc({action:'detail',id:selected!.id})
      if(job.detail?.id!==selected?.id)throw Error('detail')
      return job.detail
    },
  })
  const clear=async()=>{
    if(!confirm)return setConfirm(true)
    if(await dispatch({action:'clear'})){setConfirm(false);expand(undefined)}
  }
  return <View style={{gap:10}}>
    <View style={spread}>
      <Text style={title}>{t('historyCount',{n:n(state.history.length)})}</Text>
      {state.history.length?<View style={ui.wrap}>
        {confirm?<Button compact label={t('back')} onPress={()=>setConfirm(false)}/>:null}
        <Button compact label={t(confirm?'clearConfirm':'clearHistory')} disabled={busy}
          busy={pending==='clear'} icon="Trash2" onPress={()=>void clear()}/>
      </View>:null}
    </View>
    {confirm?<Notice warning>{t('clearHint')}</Notice>:null}
    {!state.history.length?<Notice>{t('noHistory')}</Notice>:null}
    {state.history.map(job=><View style={{gap:6}} key={job.id}>
      <Pressable accessibilityRole="button" accessibilityState={{expanded:expanded===job.id}}
        style={{...panel,...ui.row,borderColor:expanded===job.id?c.accent:c.border}}
        onPress={()=>expand(old=>old===job.id?undefined:job.id)}>
        <View style={{...ui.grow,gap:5}}>
          <Text style={title}>{job.label||t(job.manual?'manual':'online')}</Text>
          <Text style={caption}>{stamp(job.startedAt)} · {t('historySamples',{ok:n(job.ok),n:n(job.total)})}</Text>
          {job.prediction?<Text style={caption}>{t('closest',{model:job.prediction})}</Text>:null}
        </View>
        <RunState job={job}/>
        <Icon name={expanded===job.id?'ChevronUp':'ChevronDown'} size={15} color={c.foregroundMuted}/>
      </Pressable>
      {expanded===job.id?(current||detail.data?<Results job={(current??detail.data)!} busy={busy}
        pending={!!pending} edit={edit} dispatch={dispatch}/>:detail.isError?
        <Button compact label={t('retryRead')} onPress={()=>void detail.refetch()}/>:<Pending/>):null}
    </View>)}
  </View>
}

export function Fingerprint({host,width}:{host:string;width:number}) {
  const {t}=useFingerprint()
  const visible=useContext(PageVisible)
  const cache=useQueryClient()
  const rpc=useRpc(fingerprintRpc)
  const key=['codex-console',host,'fingerprint','state']
  const [mode,change]=useState<Mode>('online')
  const scroll=useRef<import('react-native').ScrollView>(null)
  const [focus,setFocus]=useState(0)
  const [form,setForm]=useState(0)
  const destination=useRef<'manual'|'results'|null>(null)
  const jump=(section:'manual'|'results',y:number)=>{
    if(section!==destination.current)return
    destination.current=null
    scroll.current?.scrollTo({y,animated:false})
  }
  const go=(page:Mode,results:boolean)=>{
    destination.current=results?'results':'manual'
    change(page)
    if(results)setFocus(v=>v+1)
    else setForm(v=>v+1)
  }
  const [manual,load]=useState<{job:Job;revision:number}>()
  const [pending,setPending]=useState<Command['action']>()
  const [failure,setFailure]=useState<Failure>()
  const [check,setCheck]=useState<{previous?:string;forced?:boolean}>()
  const lock=useRef(false)
  const query=useQuery({
    queryKey:key,queryFn:()=>rpc({action:'state'}),retry:1,staleTime:500,enabled:visible&&!pending,
    refetchInterval:q=>{
      const data=q.state.data
      if(!visible||pending)return false
      return data?.updating||data?.active?.state==='running'?1200:30_000
    },
  })
  const state=query.data
  const dispatch:Dispatch=async action=>{
    if(lock.current)return
    lock.current=true
    setPending(action.action)
    setFailure(undefined)
    setCheck(undefined)
    try {
      await cache.cancelQueries({queryKey:key})
      const next=await rpc(action)
      cache.setQueryData(key,next)
      if(next.error){setFailure(next.error);return}
      if(action.action==='clear')cache.removeQueries({queryKey:['codex-console',host,'fingerprint','detail']})
      if(action.action==='update')setCheck({previous:state?.bank?.version,forced:action.force})
      if(action.action==='start'||action.action==='manual'||action.action==='retry'&&mode==='history'){
        go(action.action==='manual'?'manual':'online',true)
      }
      return next
    } catch {setFailure('network')}
    finally {lock.current=false;setPending(undefined)}
  }
  const edit=(job:Job)=>{
    load(old=>({job,revision:(old?.revision??0)+1}))
    go('manual',false)
  }
  if(!state)return query.isPending?<Pending/>:<Button label={t('retryRead')} onPress={()=>void query.refetch()}/>
  const running=state.active?.state==='running'
  const busy=!!pending||running||state.updating
  const controls={state,dispatch,busy,pending}
  const job=state.active
  const seeResults=job&&(job.manual?'manual':'online')===mode
  const issue=failure??state.error
  const tab=(id:Mode,icon:string)=><Button icon={icon} compact={width<590} label={t(id)}
    selected={mode===id} primary={mode===id} onPress={()=>{change(id);setFailure(undefined)}}/>
  return <View style={{...ui.grow,gap:10}}>
    <View style={spread}>
      <View style={ui.wrap}>
        {tab('online','Fingerprint')}{tab('manual','ClipboardPaste')}{tab('history','History')}
      </View>
      {job&&(running||seeResults)?<View style={ui.wrap}>
        <Button compact icon={running?'Activity':'ChartNoAxesCombined'}
          label={running?t('live',{done:job.ok+job.failed,total:job.total}):t('view')}
          onPress={()=>go(job.manual?'manual':'online',true)}/>
        {running?<Button compact disabled={!!pending} label={t('stop')} icon="Square" onPress={()=>void dispatch({action:'cancel',id:job.id})}/>:null}
      </View>:null}
    </View>
    {query.isError?<View style={ui.wrap}>
      <Notice warning>{t('loadError')}</Notice>
      <Button label={t('retryRead')} disabled={query.isFetching} onPress={()=>void query.refetch()}/>
    </View>:null}
    {issue?<Notice warning>{t(`failure.${issue}`)}</Notice>:null}
    <ScrollView ref={scroll} style={ui.grow} keyboardShouldPersistTaps="handled" contentContainerStyle={{gap:12,paddingBottom:30}}>
      <Library {...controls}/>
      {check&&!state.updating&&!state.bankError&&state.bank?<Notice icon="CircleCheck">
        {t(check.previous===state.bank.version&&!check.forced?'upToDate':'updated')}
      </Notice>:null}
      <View style={{display:mode==='online'?'flex':'none'}}>
        <Online host={host} active={mode==='online'} dispatch={dispatch} wide={width>=760} busy={busy} launching={pending==='start'}/>
      </View>
      <View style={{display:mode==='manual'?'flex':'none'}} key={'manual'+form}
        onLayout={e=>{if(mode==='manual')jump('manual',e.nativeEvent.layout.y)}}>
        <Manual key={manual?.revision??0} initial={manual?.job} busy={busy} launching={pending==='manual'}
          dispatch={dispatch} generating={pending==='newPrompts'}/>
      </View>
      {mode==='history'?<History {...controls} host={host} edit={edit}/>:null}
      {seeResults?<View key={job.id+':'+focus} onLayout={e=>jump('results',e.nativeEvent.layout.y)}>
        <Results job={job} busy={busy} pending={!!pending} dispatch={dispatch} edit={edit}/>
      </View>:null}
    </ScrollView>
  </View>
}
