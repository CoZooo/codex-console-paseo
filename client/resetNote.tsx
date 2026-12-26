import { defineTranslations, openExternalUrl, useTranslation } from '@getpaseo/plugin/client'
import { Icon, useToast } from '@getpaseo/plugin/client/ui'
import { Pressable, Text, View } from 'react-native'
import { earlyReset, resetAdvice, type ResetHint, type Source } from '../shared/resets.ts'
import type { Account } from '../shared/types.ts'
import en from './locales/resets/en.json'
import zhCN from './locales/resets/zh-CN.json'
import { useFormat } from './format.ts'
import { Notice, ui, useTheme } from './ui.tsx'

export const labels=defineTranslations({resources:{en,'zh-CN':zhCN}})

export function SourceLink({site,url,title}:{site?:Source;url?:string;title?:string}) {
  const {t}=useTranslation(labels)
  const {c,tiny}=useTheme()
  const toast=useToast()
  const label=title??(site?t('source',{site}):t('post'))
  return <Pressable accessibilityRole="link" accessibilityLabel={label} hitSlop={3} style={{...ui.row,gap:2,minHeight:22}}
    onPress={()=>void openExternalUrl(site?'https://'+site+'/':url!).catch(()=>toast.show(t('linkFailed')))}>
    <Text style={{color:c.accent,fontSize:tiny}}>{label}</Text>
    <Icon name="ArrowUpRight" size={12} color={c.accent}/>
  </Pressable>
}

export function ResetNote({account,hint,now,weekly=false}:{account:Account;hint?:ResetHint;now:number;weekly?:boolean}) {
  const {t}=useTranslation(labels)
  const {stamp,tokens}=useFormat()
  const advice=resetAdvice(account,hint,now)
  if (!hint || account.kind!=='chatgpt' || !['ready','limited'].includes(account.status)) return null
  const period=account.windows.find(w=>(!weekly || w.minutes===10080) && earlyReset(w,hint,now))
  if (!period && advice!=='refresh') return null
  const week=account.weekly
  let text=t(advice==='stale'?'noQuota':'check')
  if (period) {
    const time=stamp(hint.target!)
    text=t(advice==='remaining'?'approaching':'by',{time})
    if (advice==='refresh'||advice==='stale') text+=' · '+t(advice==='refresh'?'check':'noQuota')
    const hours=(hint.target!-now)/3_600_000
    if (weekly && advice==='remaining' && period.used<100 && week?.remaining && !week.historical && week.resetAt===period.resetAt && hours>=1) {
      text=t('budget',{time,amount:tokens(Math.floor(week.remaining/hours))})
    }
  }
  return <View style={{gap:2}}>
    <Notice icon="CalendarClock">{text}</Notice>
    <View style={ui.wrap}>{hint.sources.map(site=><SourceLink key={site} site={site}/>)}</View>
  </View>
}
