import { defineTranslations, useRpc, useTranslation } from '@getpaseo/plugin/client'
import { copyText, TextInput } from '@getpaseo/plugin/client/ui'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Text, View } from 'react-native'
import { useState } from 'react'
import type { RpcInput } from '@getpaseo/plugin'
import { devicesRpc, packageLimit, type DeviceStatus } from '../shared/devices.ts'
import { Button, Notice, ui, useTheme } from './ui.tsx'
import en from './locales/devices/en.json'
import zhCN from './locales/devices/zh-CN.json'

const messages=defineTranslations({resources:{en,'zh-CN':zhCN}})

function Details({host,id}:{host:string;id:string}) {
  const {c,small,tiny}=useTheme()
  const {t,locale}=useTranslation(messages)
  const rpc=useRpc(devicesRpc)
  const cache=useQueryClient()
  const query=useQuery({
    queryKey:['codex-console',host,'devices',id],
    queryFn:()=>rpc({id,action:'inspect'}),
    retry:false,
    staleTime:0,
  })
  const [packet,setPacket]=useState('')
  const [confirmation,setConfirmation]=useState(false)
  const [busy,setBusy]=useState(false)
  const [result,setResult]=useState('')
  const [error,setError]=useState<Exclude<DeviceStatus,'ready'>|'clipboard'>()
  const fmt=(n:number)=>n.toLocaleString(locale)
  const run=async(input:RpcInput<typeof devicesRpc>)=>{
    if(busy)return
    setResult('')
    setError(undefined)
    setBusy(true)
    try {
      const response=await rpc(input)
      if(response.status!=='ready')return setError(response.status)
      if(input.action==='export') {
        if(!response.packet)return setError('empty')
        try {await copyText(response.packet)}
        catch {return setError('clipboard')}
        setResult(t('copied',{page:fmt(input.page+1),pages:fmt(response.pages)}))
      } else {
        setPacket('')
        setConfirmation(false)
        setResult(input.action==='clear'?t('removed'):response.added?t('added',{amount:fmt(response.added)}):t('duplicate'))
        await cache.invalidateQueries({queryKey:['codex-console',host]})
      }
    } catch {setError('unavailable')}
    finally {setBusy(false)}
  }
  const data=query.data
  if(!data||data.status!=='ready')return <View style={{gap:6}}>
    {!query.isPending?<Notice warning>{t(data&&data.status!=='ready'?data.status:'unavailable')}</Notice>:null}
    <Button compact label={t('retry')} busy={query.isFetching} onPress={()=>void query.refetch()}/>
  </View>
  return <View style={{gap:9}}>
    <Text style={{color:c.foreground,fontSize:small}}>{t('scope',{local:fmt(data.local),imported:fmt(data.imported)})}</Text>
    <Text style={{color:c.foregroundMuted,fontSize:small,lineHeight:small+5}}>{t('how')}</Text>
    <View style={ui.wrap}>
      {Array.from({length:data.pages},(_,page)=><Button key={page} compact icon="Copy"
        label={data.pages===1?t('copy'):t('part',{page:fmt(page+1),pages:fmt(data.pages)})}
        disabled={busy} onPress={()=>void run({action:'export',id,page})}/>)}
    </View>
    {!data.pages?<Notice>{t('empty')}</Notice>:null}
    <TextInput accessibilityLabel={t('paste')} value={packet} placeholder={t('paste')}
      editable={!busy} maxLength={packageLimit} autoComplete="off" autoCorrect={false} autoCapitalize="none"
      placeholderTextColor={c.foregroundMuted} onChangeText={value=>{setPacket(value.trim());setError(undefined);setResult('')}}
      style={{minHeight:36,borderColor:c.border,borderWidth:1,borderRadius:8,padding:8,fontSize:small,color:c.foreground}}/>
    <Text style={{fontSize:tiny,color:c.foregroundMuted}}>{t('data')}</Text>
    {confirmation?<Notice warning>{t('confirm')}</Notice>:null}
    <View style={ui.wrap}>
      {!confirmation?<Button primary compact icon="Import" label={t('import')} disabled={!packet||busy}
        onPress={()=>void run({action:'import',id,packet})}/>:null}
      {data.imported>0?<Button compact label={confirmation?t('remove'):t('clear')} disabled={busy}
        onPress={()=>confirmation?void run({action:'clear',id}):setConfirmation(true)}/>:null}
      {confirmation?<Button compact disabled={busy} label={t('cancel')} onPress={()=>setConfirmation(false)}/>:null}
    </View>
    {error?<Notice warning>{t(error)}</Notice>:result?<Notice>{result}</Notice>:null}
  </View>
}

export function DeviceImport({host,id}:{host:string;id:string}) {
  const {t}=useTranslation(messages)
  const [open,setOpen]=useState(false)
  return <View style={{gap:8}}>
    <Button compact icon={open?'ChevronUp':'MonitorSmartphone'} label={t('title')} selected={open} onPress={()=>setOpen(!open)}/>
    {open?<Details key={host+id} host={host} id={id}/>:null}
  </View>
}
