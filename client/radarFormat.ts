import { defineTranslations, useTranslation } from '@getpaseo/plugin/client'
import { ui,useTheme } from './ui.tsx'
import { useFormat } from './format.ts'
import en from './locales/radar/en.json'
import zhCN from './locales/radar/zh-CN.json'

const labels=defineTranslations({resources:{en,'zh-CN':zhCN}})

export function useRadar() {
  const {t,locale}=useTranslation(labels)
  const {c,small,tiny,base}=useTheme()
  const {stamp}=useFormat()
  const num=(n:number,digits=1)=>n.toLocaleString(locale,{maximumFractionDigits:digits})
  const rate=(n:number|null)=>n===null?'—':t('speedRate',{n:num(n)})
  const name=(model:string)=>model==='unknown'?t('unknown'):model
  const period=(range:{from:number;to:number})=>t('period',{from:stamp(range.from),to:stamp(range.to)})
  const share=(n:number,total:number)=>total>0?(n/total).toLocaleString(locale,{style:'percent',maximumFractionDigits:2}):'—'
  const panel={...ui.panel,backgroundColor:c.surface1,borderColor:c.border}
  const heading={...ui.num,fontSize:base,color:c.foreground,fontWeight:'600' as const}
  const label={...ui.num,fontSize:small,color:c.foreground}
  const caption={...ui.num,fontSize:tiny,color:c.foregroundMuted}
  const row={borderTopWidth:1,borderColor:c.border,paddingTop:10,gap:6}
  return {t,lang:locale.startsWith('zh')?'zh' as const:'en' as const,c,num,rate,name,period,share,stamp,panel,heading,label,caption,row}
}
