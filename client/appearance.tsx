import { defineTranslations, usePaseo, useRpc, useTranslation, type PluginSurfaceProps } from '@getpaseo/plugin/client'
import { TextInput } from '@getpaseo/plugin/client/ui'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pressable, Text, View } from 'react-native'
import { useState } from 'react'
import { appearance, settingsRpc, workflow, type Appearance } from '../shared/controls.ts'
import { Button, Notice, ui, useTheme } from './ui.tsx'
import { codexModels, findModel } from './workflowModel.ts'
import en from './locales/preferences/en.json'
import zhCN from './locales/preferences/zh-CN.json'

export const preferences=defineTranslations({resources:{en,'zh-CN':zhCN}})
type Theme=PluginSurfaceProps['theme']
const palettes={
  obsidian:['#0b0c10','#14161c','#20222c','#303441','#f4f4fa','#a9afc0','#9397ff','#10112c','#59ca9b','#f2b85c','#fb808e'],
  slate:['#0d141e','#161e2a','#202d3c','#32435b','#eaf1fb','#a2b4cb','#69adff','#071a32','#54c998','#ebb668','#f98589'],
  graphite:['#0c1010','#131b1a','#1d2a27','#303e3a','#eef7f4','#a1b9b0','#46d1a1','#052419','#57d69f','#f6bb62','#ff8688'],
  daylight:['#f6f8fb','#ffffff','#eaf0f8','#d8e0ec','#101b2c','#506077','#245aca','#ffffff','#13743f','#9d5707','#b72539'],
}
export function consoleTheme(host:Theme,id:Appearance['theme']):Theme {
  if(id==='host') return host
  const [surface0,surface1,surface2,border,foreground,foregroundMuted,accent,accentForeground,statusSuccess,statusWarning,statusDanger]=palettes[id]
  return {...host,colors:{...host.colors,surface0,surface1,surface2,border,foreground,foregroundMuted,accent,accentForeground,statusSuccess,statusWarning,statusDanger}}
}
const defaults = {appearance:appearance.parse({}),workflow:workflow.parse({})}
const queryKey=(host:string)=>['codex-console',host,'controls']
export function useConfig(host:string) {
  const rpc=useRpc(settingsRpc)
  return useQuery({queryKey:queryKey(host),queryFn:()=>rpc({}),staleTime:15000,refetchInterval:60000})
}

export function useAppearance(host:string) {
  return useConfig(host).data?.appearance ?? defaults.appearance
}

export function AppearancePanel({host,independent}:{host:string;independent:boolean}) {
  const query=useConfig(host)
  const paseo=usePaseo()
  const catalog=useQuery({queryKey:['codex-console',host,'catalog'],queryFn:()=>codexModels(paseo),
    staleTime:60_000,retry:false})
  const rpc=useRpc(settingsRpc)
  const cache=useQueryClient()
  const {c,small,base}=useTheme()
  const {t}=useTranslation(preferences)
  const {appearance:a,workflow:w}=query.data??defaults
  const update=useMutation({mutationFn:rpc,onSuccess:async data=>{
    await cache.cancelQueries({queryKey:queryKey(host)})
    cache.setQueryData(queryKey(host),data)
    if (!data.appearance.showRadar) cache.removeQueries({queryKey:['codex-console',host,'radar']})
  }})
  const [draft,setDraft]=useState<Pick<typeof w,'planner'|'executor'>>()
  const [picker,setPicker]=useState<'planner'|'executor'>()
  const busy=query.isPending || update.isPending
  const panel={...ui.panel,backgroundColor:c.surface1,borderColor:c.border}
  const heading={fontSize:base,color:c.foreground,fontWeight:'600' as const}
  const toggle=(label:string,value:boolean,change:()=>void)=>
    <Pressable key={label} accessibilityLabel={label} accessibilityRole="switch" accessibilityState={{checked:value,disabled:busy}}
      disabled={busy} onPress={change} style={{...ui.row,minHeight:32}}>
      <Text style={{...ui.grow,fontSize:base,color:c.foreground}}>{label}</Text>
      <Text style={{fontSize:small,color:c.foregroundMuted}}>{t(value?'on':'off')}</Text>
      <View style={{width:34,padding:3,borderRadius:11,backgroundColor:value?c.accent:c.border,alignItems:value?'flex-end':'flex-start'}}>
        <View style={{width:14,height:14,borderRadius:7,backgroundColor:value?c.accentForeground:c.foregroundMuted}} />
      </View>
    </Pressable>
  return <>
    {query.isError||update.isError ? <Notice warning>{t('failure')}</Notice> : null}
    <View style={panel}>
      <Text style={heading}>{t('theme')}</Text>
      <View style={{...ui.wrap,gap:10}}>
        {(['host','obsidian','slate','graphite','daylight'] as const).map(theme=>{
          const colors=theme==='host'?null:palettes[theme]
          return <Pressable key={theme} accessibilityRole="radio" accessibilityState={{checked:a.theme===theme}}
            disabled={busy} onPress={()=>update.mutate({appearance:{...a,theme}})}
            style={{gap:7,minWidth:102,flexGrow:1,borderRadius:10,padding:9,borderWidth:1,borderColor:a.theme===theme?c.accent:c.border}}>
            <View style={{backgroundColor:colors?.[0]??c.surface0,height:34,borderRadius:6,padding:8,gap:5}}>
              <View style={{width:'60%',height:5,borderRadius:3,backgroundColor:colors?.[6]??c.accent}}/>
              <View style={{width:'85%',height:4,borderRadius:3,backgroundColor:colors?.[5]??c.foregroundMuted}}/>
            </View>
            <Text style={{color:c.foreground,fontSize:small}}>{t(theme)}</Text>
          </Pressable>
        })}
      </View>
      <Text style={heading}>{t('visibility')}</Text>
      {(['showRadar','showSidebar','showAccount','showContext','showWhenNative','showSpeed','showAgents','showPresetCapture'] as const)
        .filter(k=>k!=='showWhenNative'||a.showContext)
        .map(k=>toggle(t(k),a[k],()=>update.mutate({appearance:{...a,[k]:!a[k]}})))}
    </View>
    {independent ? <View style={panel}>
      <Text style={heading}>{t('recovery')}</Text>
      {(['retry','resume','notify'] as const).map(k=>toggle(t(k),w[k],()=>update.mutate({workflow:{...w,[k]:!w[k]}})))}
      <Notice>{t('resumeHint')}</Notice>
    </View> : null}
    <View style={panel}>
      <Text style={heading}>{t('profiles')}</Text>
      <Notice>{t('profileHint')}</Notice>
      {(['planner','executor'] as const).map(key=>{
        const value=(draft??w)[key]
        const set=(patch:Partial<typeof value>)=>setDraft({planner:w.planner,executor:w.executor,...draft,[key]:{...value,...patch}})
        const models=catalog.data??[]
        const selected=findModel(models,value.model)
        const efforts=selected?.thinkingOptions??[]
        const useModel=(model:string)=>{
          const next=findModel(models,model)
          const thinking=next?.thinkingOptions?.some(o=>o.id===value.thinking)?value.thinking:''
          set({model,thinking})
          setPicker(undefined)
        }
        return <View key={key} style={{gap:7}}>
          <Text style={{fontSize:small,color:c.foregroundMuted}}>{t(key)}</Text>
          {models.length ? <Button label={selected&&value.model?selected.label:value.model||t('inherit')} compact
            icon={picker===key?'ChevronUp':'ChevronDown'} accessibilityLabel={t(key)+' · '+t('model')}
            disabled={busy} onPress={()=>setPicker(picker===key?undefined:key)} /> :
          <TextInput accessibilityLabel={t(key)+' · '+t('model')} autoCapitalize="none" autoCorrect={false}
            style={{fontSize:base,borderRadius:7,borderColor:c.border,borderWidth:1,color:c.foreground,padding:8}}
            placeholder={t('model')} placeholderTextColor={c.foregroundMuted} value={value.model}
            maxLength={150} editable={!busy} onChangeText={model=>set({model:model.trim(),thinking:''})}/>}
          {picker===key&&models.length ? <View style={ui.wrap}>
            <Button compact label={t('inherit')} selected={!value.model} disabled={busy} onPress={()=>useModel('')}/>
            {models.map(m=><Button compact label={m.label} key={m.id} selected={!!value.model&&selected?.id===m.id}
              disabled={busy||m.id.length>150} onPress={()=>useModel(m.id)}/>)}
          </View> : null}
          <View style={ui.wrap}>
            <Text style={{fontSize:small,color:c.foregroundMuted}}>{t('effort')}</Text>
            <Button compact label={t('inherit')} selected={!value.thinking} disabled={busy} onPress={()=>set({thinking:''})}/>
            {efforts.map(option=>
              <Button key={option.id} compact label={option.label} selected={option.id===value.thinking}
                disabled={busy||option.id.length>60} onPress={()=>set({thinking:option.id})}/>)}
            {value.thinking&&!efforts.some(o=>o.id===value.thinking)?
              <Text style={{color:c.foregroundMuted,fontSize:small}}>{value.thinking}</Text>:null}
          </View>
        </View>
      })}
      {draft ? <View style={ui.wrap}>
        <Button label={t('save')} primary busy={busy} onPress={()=>update.mutate({workflow:{...w,...draft}},{onSuccess:()=>setDraft(undefined)})}/>
        <Button label={t('discard')} disabled={busy} onPress={()=>{setDraft(undefined);setPicker(undefined)}}/>
      </View> : null}
    </View>
  </>
}
