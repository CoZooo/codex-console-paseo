import { defineTranslations, useTranslation } from '@getpaseo/plugin/client'
import { copyText, Icon, TextInput, useToast } from '@getpaseo/plugin/client/ui'
import { Pressable, Text } from 'react-native'
import { ui, useTheme } from '../ui.tsx'
import en from '../locales/fingerprint/en.json'
import zhCN from '../locales/fingerprint/zh-CN.json'

const messages=defineTranslations({resources:{en,'zh-CN':zhCN}})

export function useFingerprint() {
  const {t,locale}=useTranslation(messages)
  const {c,base,small,tiny}=useTheme()
  const n=(value:number,digits=0)=>value.toLocaleString(locale,{maximumFractionDigits:digits})
  const pct=(value:number)=>value.toLocaleString(locale,{style:'percent',maximumFractionDigits:1})
  const stamp=(at:number)=>new Date(at).toLocaleString(locale,{
    year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false,
  })
  const title={fontSize:base,fontWeight:'600' as const,color:c.foreground}
  const label={...ui.num,fontSize:small,color:c.foreground}
  const caption={...ui.num,fontSize:tiny,lineHeight:tiny+5,color:c.foregroundMuted}
  const panel={...ui.panel,backgroundColor:c.surface1,borderColor:c.border}
  const line={borderTopColor:c.border,borderTopWidth:1,paddingTop:10,gap:8}
  return {t,c,n,pct,stamp,title,label,caption,panel,line,locale}
}

export const spread={...ui.wrap,justifyContent:'space-between' as const}

export function Field({value,change,placeholder,multiline=false,limit,submit,disabled}:{
  value:string;change:(value:string)=>void;placeholder:string;multiline?:boolean;limit:number;submit?:()=>void;disabled?:boolean
}) {
  const {c,label}=useFingerprint()
  return <TextInput accessibilityLabel={placeholder} placeholder={placeholder} placeholderTextColor={c.foregroundMuted}
    autoCapitalize="none" autoCorrect={false} autoComplete="off" editable={!disabled} multiline={multiline}
    value={value} onChangeText={change} onSubmitEditing={submit} maxLength={limit}
    style={{...label,backgroundColor:c.surface0,borderColor:c.border,borderRadius:8,borderWidth:1,
      paddingHorizontal:10,paddingVertical:8,minWidth:0,minHeight:36,...(multiline?{height:92,textAlignVertical:'top'}:{})}}/>
}

export function Copy({text,label}:{text:string|(()=>string);label:string}) {
  const toast=useToast()
  const {c,t,caption}=useFingerprint()
  const copy=async()=>{
    try { await copyText(typeof text==='string'?text:text()); toast.show(t('copied')) }
    catch { toast.show(t('copyError')) }
  }
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={copy} hitSlop={4}
    style={({pressed})=>({...ui.row,gap:5,paddingHorizontal:5,minHeight:28,borderRadius:6,backgroundColor:pressed?c.surface2:undefined})}>
    <Icon name="Copy" size={14} color={c.foregroundMuted}/>
    <Text style={caption}>{label}</Text>
  </Pressable>
}

export function Disclosure({title,open,toggle}:{title:string;open:boolean;toggle:()=>void}) {
  const {c,label}=useFingerprint()
  return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{expanded:open}}
    onPress={toggle} style={{...ui.row,minHeight:30}}>
    <Icon name={open?'ChevronDown':'ChevronRight'} size={15} color={c.foregroundMuted}/>
    <Text style={{...label,flexShrink:1,fontWeight:'500'}}>{title}</Text>
  </Pressable>
}
