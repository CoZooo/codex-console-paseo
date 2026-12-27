import { useTranslation } from '@getpaseo/plugin/client'
import { TextInput } from '@getpaseo/plugin/client/ui'
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { UsageRange } from '../shared/usageRange.ts'
import { insightsMessages } from './insightsMessages.ts'
import { Button, Notice, ui, useTheme } from './ui.tsx'
import { clockText, localDate, selectedRange } from './usageDates.ts'

type Edge = 'from' | 'to'

function monthStart(at:number, offset = 0) {
  const d = new Date(at)
  return new Date(d.getFullYear(), d.getMonth() + offset, 1).getTime()
}

export function RangePicker({value, cancel, apply}: {
  value?: UsageRange; cancel:()=>void; apply:(range:UsageRange)=>void
}) {
  const {t,locale} = useTranslation(insightsMessages)
  const {c,base,small} = useTheme()
  const today = localDate(Date.now()), first = localDate(today, -364)
  const [dates,setDates] = useState(()=>({
    from:value ? Math.max(first, localDate(value.from)) : localDate(today, -6),
    to:value ? localDate(value.to-1) : today,
  }))
  const [times,setTimes] = useState(()=>({
    from:value ? clockText(value.from) : '00:00',
    to:value ? clockText(value.to-1) : '23:59',
  }))
  const [edge,setEdge] = useState<Edge>('from')
  const [month,setMonth] = useState(()=>monthStart(dates.from))
  const [submitted,setSubmitted] = useState(false)
  const result = selectedRange(dates.from,dates.to,times.from,times.to)
  const full = new Intl.DateTimeFormat(locale,{year:'numeric',month:'short',day:'numeric'})
  const weekday = new Intl.DateTimeFormat(locale,{weekday:'narrow'})
  const offset = (new Date(month).getDay()+6)%7
  const end = monthStart(month,1)
  const count = new Date(end-1).getDate()
  const choose = (at:number)=>{
    if (edge==='from') {
      setDates({from:at, to:Math.max(at,dates.to)})
      setEdge('to')
    } else if (at < dates.from) {
      setDates({from:at,to:at})
    } else {
      setDates({...dates,to:at})
      setEdge('from')
    }
  }
  const focus = (key:Edge)=>{
    setEdge(key)
    setMonth(monthStart(dates[key]))
  }
  const submit = ()=>{
    if (typeof result === 'string') setSubmitted(true)
    else apply(result)
  }
  return <View style={{...ui.panel,backgroundColor:c.surface1,borderColor:c.border,padding:10,maxWidth:520}}>
    <View style={ui.wrap}>
      {(['from','to'] as const).map(key=><View key={key} style={{flexBasis:200,flexGrow:1,gap:4}}>
        <Text style={{fontSize:small,color:c.foregroundMuted}}>{t(key==='from'?'scope.from':'scope.to')}</Text>
        <View style={{...ui.row,gap:5}}>
          <Pressable accessibilityRole="button" accessibilityState={{selected:edge===key}}
            accessibilityLabel={t(key==='from'?'scope.from':'scope.to')+' '+full.format(dates[key])}
            onPress={()=>focus(key)} style={{...ui.grow,minHeight:36,justifyContent:'center',alignItems:'center',
              borderRadius:7,borderWidth:1,borderColor:edge===key?c.accent:c.border,backgroundColor:edge===key?c.surface2:c.surface0}}>
            <Text style={{...ui.num,fontSize:small,color:c.foreground}}>{full.format(dates[key])}</Text>
          </Pressable>
          <TextInput accessibilityLabel={t(key==='from'?'scope.fromTime':'scope.toTime')} selectTextOnFocus
            value={times[key]} maxLength={5} autoCorrect={false} keyboardType="numbers-and-punctuation"
            onFocus={()=>focus(key)}
            onChangeText={text=>setTimes({...times,[key]:text.replace('：',':')})}
            onSubmitEditing={submit}
            style={{...ui.num,width:67,minHeight:36,textAlign:'center',fontSize:base,color:c.foreground,borderRadius:7,
              padding:4,borderWidth:1,borderColor:c.border,backgroundColor:c.surface0}} />
        </View>
      </View>)}
    </View>
    <View style={{...ui.row,justifyContent:'space-between'}}>
      <Button icon="ChevronLeft" label="" accessibilityLabel={t('scope.previousMonth')} disabled={month<=first}
        onPress={()=>setMonth(monthStart(month,-1))} />
      <Text style={{fontWeight:'600',fontSize:base,color:c.foreground}}>
        {new Date(month).toLocaleDateString(locale,{year:'numeric',month:'long'})}
      </Text>
      <Button icon="ChevronRight" label="" accessibilityLabel={t('scope.nextMonth')} disabled={end>today}
        onPress={()=>setMonth(end)} />
    </View>
    <View style={{gap:3}}>
      <View style={{...ui.row,gap:0}}>
        {Array.from({length:7},(_,i)=><Text key={i} style={{...ui.grow,textAlign:'center',fontSize:small,color:c.foregroundMuted}}>
          {weekday.format(localDate(month,i-offset))}
        </Text>)}
      </View>
      {Array.from({length:Math.ceil((count+offset)/7)},(_,week)=><View key={week} style={{...ui.row,gap:0}}>
        {Array.from({length:7},(_,i)=>{
          const index = week*7+i-offset
          if (index<0 || index>=count) return <View key={i} style={ui.grow}/>
          const at = localDate(month,index)
          const disabled = at<first || at>today
          const active = at===dates.from || at===dates.to
          const inside = at>dates.from && at<dates.to
          return <Pressable key={i} accessibilityRole="button" accessibilityLabel={full.format(at)}
            accessibilityState={{disabled,selected:active||inside}} disabled={disabled} onPress={()=>choose(at)}
            style={({pressed})=>({...ui.grow,height:34,alignItems:'center',justifyContent:'center',
              opacity:disabled?0.35:pressed?0.6:1,borderRadius:active?7:0,
              backgroundColor:active?c.accent:inside?c.surface2:'transparent'})}>
            <Text style={{...ui.num,fontSize:base,color:active?c.accentForeground:at===today?c.accent:c.foreground,
              fontWeight:active||at===today?'600':'400'}}>{index+1}</Text>
          </Pressable>
        })}
      </View>)}
    </View>
    {submitted && typeof result==='string'?<Notice warning>{t(result==='invalidTime'?'scope.invalidTime':'scope.reversed')}</Notice>:null}
    <View style={{...ui.wrap,justifyContent:'space-between'}}>
      <Text style={{fontSize:small,color:c.foregroundMuted}}>{Intl.DateTimeFormat().resolvedOptions().timeZone}</Text>
      <View style={ui.row}>
        <Button label={t('common.cancel')} onPress={cancel}/>
        <Button primary label={t('scope.apply')} onPress={submit}/>
      </View>
    </View>
  </View>
}
