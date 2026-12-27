import { useRpc } from '@getpaseo/plugin/client'
import { Icon, ScrollView } from '@getpaseo/plugin/client/ui'
import { useQuery } from '@tanstack/react-query'
import { useContext, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { fingerprintModel, fingerprintRpc, type Effort, type Source, type Target } from '../../shared/fingerprint.ts'
import { validModel } from '../../shared/pricing.ts'
import { PageVisible } from '../data.ts'
import { Button, Notice, Pending, ui } from '../ui.tsx'
import { type Dispatch } from './model.ts'
import { Disclosure, Field, spread, useFingerprint } from './parts.tsx'

const efforts:Effort[]=['default','low','medium','high','xhigh']

function Models({source,selected,toggle,full}:{
  source:Source;selected:Set<string>;toggle:(model:string)=>void;full:boolean
}) {
  const {t,c,label,caption,n}=useFingerprint()
  const [search,setSearch]=useState('')
  const [limit,setLimit]=useState(40)
  const key=search.trim()
  const custom=source.kind==='subscription'
  const add=custom && !!key && !source.models.includes(key)
  const valid=fingerprintModel.safeParse(key).success&&validModel(key)&&!key.includes('/')&&!key.includes('..')
  const matches=source.models.filter(m=>m.toLowerCase().includes(key.toLowerCase()))
  return <>
    {source.error?<Notice warning>{t(`failure.${source.error}`)}</Notice>:null}
    <View style={ui.row}>
      <View style={ui.grow}>
        <Field value={search} change={s=>{setSearch(s);setLimit(40)}} placeholder={t(custom?'searchOrEnter':'search')} limit={200}
          submit={()=>{if(add && valid && !full && !selected.has(key)){toggle(key);setSearch('')}}}/>
      </View>
      {add?<Button icon="Plus" disabled={full||!valid||selected.has(key)} label={t('add')}
        onPress={()=>{toggle(key);setSearch('')}}/>:null}
    </View>
    {add && !valid?<Notice warning>{t('invalidModel')}</Notice>:null}
    {matches.length?<ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{maxHeight:210}}>
      {matches.slice(0,limit).map(model=>{
        const checked=selected.has(model)
        const disabled=full && !checked
        return <Pressable key={model} accessibilityRole="checkbox" accessibilityLabel={model}
          accessibilityState={{checked,disabled}} disabled={disabled} onPress={()=>toggle(model)}
          style={({pressed})=>({...ui.row,padding:9,borderRadius:8,minHeight:40,
            opacity:disabled?0.5:1,backgroundColor:pressed||checked?c.surface2:undefined})}>
          <Icon name={checked?'SquareCheck':'Square'} color={checked?c.accent:c.foregroundMuted} size={16}/>
          <Text style={{...label,...ui.grow,fontWeight:checked?'600':'400',color:checked?c.accent:c.foreground}}>{model}</Text>
        </Pressable>
      })}
      {matches.length>limit?<Button label={t('more',{n:n(matches.length-limit)})} compact onPress={()=>setLimit(limit+40)}/>:null}
    </ScrollView>:!add && !source.error?<Text style={caption}>{t(key?'noMatch':custom?'enterModel':'noModels')}</Text>:null}
  </>
}

export function Online({host,wide,busy,dispatch,launching,active}:{
  host:string;wide:boolean;busy:boolean;dispatch:Dispatch;launching:boolean;active:boolean
}) {
  const {t,panel,title,label,caption,n,line}=useFingerprint()
  const rpc=useRpc(fingerprintRpc)
  const visible=useContext(PageVisible)
  const catalog=useQuery({queryKey:['codex-console',host,'fingerprint','catalog'],queryFn:async()=>{
    const data=await rpc({action:'catalog'})
    if(data.error||!data.catalog) throw Error('catalog')
    return data.catalog
  },enabled:visible&&active,staleTime:60_000,retry:false})
  const sources=catalog.data??[]
  const [chosen,choose]=useState<string>()
  const [targets,select]=useState<Target[]>([])
  const [effort,setEffort]=useState<Effort>('default')
  const [parallel,setParallel]=useState(1)
  const [timeout,setTimeoutSeconds]=useState(120)
  const [advanced,showAdvanced]=useState(false)
  const source=sources.find(s=>s.id===chosen)??sources.find(s=>!s.error&&s.models.length)??sources.find(s=>!s.error)??sources[0]
  const selected=new Set(targets.filter(x=>x.account===source?.id).map(x=>x.model))
  const remove=({account,model}:Target)=>select(old=>old.filter(x=>x.account!==account||x.model!==model))
  const toggle=(model:string)=>{
    if(!source)return
    const target={account:source.id,model}
    if(selected.has(model))remove(target)
    else select(old=>old.length>=24?old:[...old,target])
  }
  const picks=targets.map(target=>({target,from:sources.find(s=>s.id===target.account)}))
  const invalid=picks.some(({from,target})=>!from||from.kind!=='subscription'&&!from.models.includes(target.model))
  const direct=picks.some(({from})=>from?.kind==='subscription')
  return <View style={{gap:12,flexDirection:wide?'row':'column',alignItems:'stretch'}}>
    <View style={{...panel,...(wide?ui.grow:{})}}>
      <View style={spread}>
        <Text style={title}>{t('chooseModels')}</Text>
        <Button compact icon="RefreshCw" label={t('reloadModels')} busy={catalog.isFetching}
          onPress={()=>void catalog.refetch()}/>
      </View>
      {catalog.isPending?<Pending/>:catalog.isError?<Notice warning>{t('catalogError')}</Notice>:null}
      {source?<View style={{gap:8}}>
        <Text style={caption}>{t('source')}</Text>
        <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{maxHeight:110}} contentContainerStyle={ui.wrap}>
          {sources.map(s=><Button key={s.id} compact icon={s.kind==='subscription'?'UserRound':'Route'}
            label={s.name} selected={source.id===s.id} onPress={()=>choose(s.id)}/>)}
        </ScrollView>
        <Models key={source.id} source={source} full={targets.length>=24} selected={selected} toggle={toggle}/>
      </View>:catalog.isSuccess?<Notice>{t('noSource')}</Notice>:null}
    </View>
    <View style={{...panel,...(wide?{width:'41%'}:{})}}>
      <View style={spread}>
        <Text style={title}>{t('selected',{n:n(targets.length)})}</Text>
        {picks.length?<Button compact label={t('clearSelection')} onPress={()=>select([])}/>:null}
      </View>
      {picks.length?<ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{maxHeight:154}}>
        {picks.map(({from,target})=><View key={JSON.stringify(target)} style={{...ui.row,minHeight:43,paddingVertical:3}}>
          <View style={ui.grow}>
            <Text style={{...label,fontWeight:'500'}}>{target.model}</Text>
            <Text style={caption}>{from?.name??t('missingSource')}</Text>
          </View>
          <Button compact icon="X" label="" accessibilityLabel={t('remove',{model:target.model,source:from?.name??t('missingSource')})}
            onPress={()=>remove(target)}/>
        </View>)}
      </ScrollView>:<Text style={caption}>{t('chooseHint')}</Text>}
      {invalid?<Notice warning>{t('failure.invalidTarget')}</Notice>:null}
      <View style={line}>
        <Text style={label}>{t('reasoning')}</Text>
        <View style={ui.wrap}>
          {efforts.map(v=><Button key={v} compact label={t(`effort.${v}`)} selected={effort===v} onPress={()=>setEffort(v)}/>)}
        </View>
        <Disclosure title={t('advanced')} open={advanced} toggle={()=>showAdvanced(!advanced)}/>
        {advanced?<>
          <View style={spread}>
            <Text style={label}>{t('parallel')}</Text>
            <View style={ui.wrap}>{[1,2,3].map(v=><Button key={v} label={n(v)} compact selected={parallel===v} onPress={()=>setParallel(v)}/>)}</View>
          </View>
          <View style={spread}>
            <Text style={label}>{t('timeout')}</Text>
            <View style={ui.wrap}>{[30,60,120,300].map(v=><Button key={v} label={t('seconds',{n:n(v)})} compact selected={timeout===v}
              onPress={()=>setTimeoutSeconds(v)}/>)}</View>
          </View>
        </>:null}
      </View>
      {direct?<Notice>{t('direct')}</Notice>:null}
      <View style={{...line,marginTop:'auto'}}>
        <Text style={caption}>{targets.length?t('cost',{n:n(targets.length*3)}):t('perModel')}</Text>
        <Button primary icon="Play" busy={launching} label={t('start')} disabled={!targets.length || invalid || busy || catalog.isFetching}
          onPress={()=>void dispatch({action:'start',targets,parallel,timeout,effort})}/>
      </View>
    </View>
  </View>
}
