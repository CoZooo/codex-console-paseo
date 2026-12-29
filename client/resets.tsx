import { useRpc, useTranslation } from '@getpaseo/plugin/client'
import { Icon, ScrollView } from '@getpaseo/plugin/client/ui'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useContext, useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { resetAdvice, resetPollInterval, resetsRpc, type ResetSnapshot } from '../shared/resets.ts'
import { PageVisible, useActions, useDashboard } from './data.ts'
import { accountName, useFormat } from './format.ts'
import { quotaMeters } from './pace.ts'
import { ResetHistory } from './resetHistory.tsx'
import { labels, SourceLink } from './resetNote.tsx'
import { Bar, Button, Notice, ui, useDelayedBusy, useTheme } from './ui.tsx'

function useStyles() {
  const {c,small,tiny,base,title}=useTheme()
  const {t,locale}=useTranslation(labels)
  const {stamp}=useFormat()
  return {c,t,locale,stamp,
    panel:{...ui.panel,borderColor:c.border,backgroundColor:c.surface1},
    heading:{fontSize:base,fontWeight:'600' as const,color:c.foreground},
    label:{...ui.num,fontSize:small,color:c.foregroundMuted},
    caption:{...ui.num,fontSize:tiny,color:c.foregroundMuted},
    value:{...ui.num,fontSize:title,fontWeight:'600' as const,color:c.foreground},
  }
}

function ResetOverview({data,now,wide}:{data:ResetSnapshot;now:number;wide:boolean}) {
  const {c,t,locale,stamp,panel,heading,label,caption,value}=useStyles()
  const {events,summary,forecast:f,hint}=data
  const planned=data.upcoming?.filter(e=>e.target && e.target>now)??[]
  const upcoming=hint && hint.expires>now && hint.target && hint.target>now ? hint.target : undefined
  const latest=events.find(e=>e.kind==='regular' && e.confirmed && e.at<=now)
  const banked=events.find(e=>e.kind==='banked' && e.confirmed && e.at<=now)
  const next=planned[0]??(upcoming?events.find(e=>e.kind==='scheduled' && e.target===upcoming):undefined)
  const watch=events.find(e=>e.kind==='watch' && e.at>(latest?.at??0) && e.at<=now && now<(e.expires??e.at+86400000))
  const pending=events.find(e=>e.kind==='banked' && !e.confirmed && e.at>(banked?.at??0) &&
    e.at<=now && (e.target?e.target>now:now-e.at<86400000))
  const current=banked && banked.at>(latest?.at??0)?banked:latest
  const focus=next??watch??pending??current
  const left=next?.target?Math.ceil((next.target-now)/60000):0
  const metric=(name:string,amount:string)=><View key={name} style={{flexGrow:1,minWidth:95,gap:3}}>
    <Text style={caption}>{name}</Text>
    <Text style={{...heading,...ui.num}}>{amount}</Text>
  </View>
  const card={...panel,flexGrow:1,flexBasis:wide?'45%' as const:'100%' as const,minWidth:0}
  const clock=(hour:number)=>{
    const time=new Date(now)
    time.setUTCHours(hour,0,0,0)
    return time.toLocaleTimeString(locale,{hour:'2-digit',minute:'2-digit',hour12:false})
  }
  const days=(n:number)=>t('days',{n:n.toLocaleString(locale,{maximumFractionDigits:1})})
  return <View style={{flexDirection:'row',flexWrap:'wrap',gap:12}}>
    {focus?<View style={card}>
      <View style={{...ui.wrap,justifyContent:'space-between'}}>
        <View style={ui.row}>
          <Icon name={next?'CalendarClock':'History'} color={c.accent} size={17}/>
          <Text style={heading}>{t(next?'next':watch?'watch':pending?'grantUpdate':focus===latest?'latest':'banked')}</Text>
        </View>
        {focus.url?<SourceLink url={focus.url}/>:null}
      </View>
      <View style={{gap:4}}>
        <Text style={{...value,color:next?c.accent:c.foreground}}>
          {next?t('by',{time:stamp(next.target!)}):stamp(focus.at)}
        </Text>
        {next?<Text style={label}>{t('timeLeft',{hours:Math.floor(left/60),minutes:left%60})}</Text>:null}
        {focus===watch && watch.watchChance!=null?<Text style={label}>{t('watchChance',{n:watch.watchChance})}</Text>:null}
        {focus===watch && watch.expires?<Text style={caption}>{t('watchUntil',{time:stamp(watch.expires)})}</Text>:null}
      </View>
      <Text selectable style={{...label,color:c.foreground,lineHeight:label.fontSize+6}}>{focus.text}</Text>
      {planned.length>1?<View style={{gap:6,borderTopWidth:1,borderColor:c.border,paddingTop:10}}>
        <Text style={caption}>{t('later')}</Text>
        {planned.slice(1).map(event=><View key={event.target} style={{...ui.wrap,justifyContent:'space-between'}}>
          <Text style={{...label,color:c.foreground}}>{t('by',{time:stamp(event.target!)})}</Text>
          {event.url?<SourceLink url={event.url}/>:null}
        </View>)}
      </View>:null}
      <View style={{...ui.wrap,marginTop:'auto',borderTopWidth:1,borderColor:c.border,paddingTop:10,gap:12}}>
        {latest && latest!==focus?metric(t('latest'),stamp(latest.at)):null}
        {banked && banked!==focus?metric(t('banked'),stamp(banked.at)):null}
        {summary?metric(t('total'),summary.total.toLocaleString(locale)):null}
        {summary?.averageDays!=null?metric(t('average'),days(summary.averageDays)):null}
      </View>
    </View>:null}
    {f?<View style={card}>
      <View style={{...ui.wrap,justifyContent:'space-between'}}>
        <Text style={heading}>{t(f.p24!=null || f.p48!=null?'forecast':'global')}</Text>
        <Text style={caption}>{t('fresh',{time:stamp(f.updatedAt)})}</Text>
      </View>
      <View style={{...ui.row,gap:16}}>
        {(['p24','p48'] as const).map(key=>{
          const pct=f.p24!=null || f.p48!=null?f[key]:key==='p24'?f.global24:f.global48
          return pct==null?null:<View key={key} style={{...ui.grow,gap:7}}>
            <Text style={label}>{t(key)}</Text>
            <Text style={value}>{pct}%</Text>
            <Bar value={pct} color={c.accent}/>
          </View>
        })}
      </View>
      {next?<Text style={caption}>{t('prediction')}</Text>:null}
      <View style={{...ui.wrap,marginTop:'auto',borderTopWidth:1,borderColor:c.border,paddingTop:10,gap:12}}>
        {f.paceDays!=null?metric(t('pace'),days(f.paceDays)):null}
        {f.signal!=null && (next || watch)?metric(t('signal'),f.signal+'/100'):null}
        {f.windowStart!=null && f.windowEnd!=null?metric(t('window'),t('windowValue',{start:clock(f.windowStart),end:clock(f.windowEnd)})):null}
      </View>
    </View>:null}
  </View>
}

function ResetPatterns({forecast:f,now}:{forecast:NonNullable<ResetSnapshot['forecast']>;now:number}) {
  const {c,t,locale,stamp,panel,heading,label,caption}=useStyles()
  const [expanded,setExpanded]=useState(false)
  const [selected,setSelected]=useState<number>()
  const dates=f.history??[]
  if (!dates.length && !f.wait && !f.globalWait && f.global24==null && f.global48==null) return null
  const day=86_400_000
  const days=(n:number)=>t('days',{n:n.toLocaleString(locale,{maximumFractionDigits:1})})
  const age=(at:number)=>now-at<3_600_000?t('minutes',{n:Math.floor((now-at)/60_000)})
    :now-at<day?t('hours',{n:Math.floor((now-at)/3_600_000)}):days((now-at)/day)
  const opportunity=f.lastAt??dates[dates.length-1]
  const counts=Array<number>(8).fill(0)
  for (const at of dates) counts[Math.floor(new Date(at).getHours()/3)]++
  const maximum=Math.max(1,...counts)
  const band=(i:number)=>t('band',{start:String(i*3).padStart(2,'0'),end:String(i*3+3).padStart(2,'0'),n:counts[i]})
  const line={borderTopWidth:1,borderColor:c.border,paddingTop:10,gap:7}
  const groups=[
    {key:'global',p24:f.global24,p48:f.global48,wait:f.globalWait,at:f.globalLastAt},
    {key:'forecast',p24:f.p24,p48:f.p48,wait:f.wait,at:opportunity},
  ] as const
  return <View style={panel}>
    <Pressable accessibilityRole="button" accessibilityLabel={t('patterns')} accessibilityState={{expanded}}
      onPress={()=>setExpanded(!expanded)} style={{...ui.row,minHeight:30}}>
      <View style={{...ui.grow,...ui.wrap,justifyContent:'space-between'}}>
        <Text style={heading}>{t('patterns')}</Text>
        {opportunity && opportunity<=now?<Text style={label}>{t('elapsed',{time:age(opportunity)})}</Text>:null}
      </View>
      <Icon name={expanded?'ChevronUp':'ChevronDown'} size={16} color={c.foregroundMuted}/>
    </Pressable>
    {expanded?<View style={{gap:12}}>
      {groups.map(({key,p24,p48,wait,at})=>p24==null && p48==null && !wait?null:<View key={key} style={line}>
        <View style={{...ui.wrap,justifyContent:'space-between'}}>
          <Text style={heading}>{t(key)}</Text>
          {at?<Text style={caption}>{t('previous',{time:stamp(at)})}</Text>:null}
        </View>
        <View style={{...ui.wrap,columnGap:18}}>
          {p24!=null?<Text style={label}>{t('p24')} · {p24}%</Text>:null}
          {p48!=null?<Text style={label}>{t('p48')} · {p48}%</Text>:null}
        </View>
        {wait?<View style={{...ui.wrap,columnGap:12}}>
          <Text style={caption}>{t('intervals',{n:wait.sample})}</Text>
          {wait.median!=null?<Text style={caption}>{t('median')} · {days(wait.median)}</Text>:null}
          {wait.mean!=null?<Text style={caption}>{t('average')} · {days(wait.mean)}</Text>:null}
          {wait.longest!=null?<Text style={caption}>{t('longest')} · {days(wait.longest)}</Text>:null}
        </View>:null}
      </View>)}
      {dates.length?<View style={line}>
        <Text style={heading}>{t('timeOfDay')}</Text>
        <Text style={caption}>{t('span',{start:stamp(dates[0]),end:stamp(dates[dates.length-1])})}</Text>
        {f.globalCount!=null && f.bankedCount!=null?
          <Text style={label}>{t('samples',{regular:f.globalCount,banked:f.bankedCount})}</Text>:null}
        <View style={{flexDirection:'row',gap:3}}>
          {counts.map((n,i)=><Pressable key={i} accessibilityRole="button" accessibilityLabel={band(i)}
            accessibilityState={{selected:i===selected}} onPress={()=>setSelected(i===selected?undefined:i)}
            style={{...ui.grow,gap:5,alignItems:'center'}}>
            <Text style={caption}>{n}</Text>
            <View style={{height:64,width:'78%',justifyContent:'flex-end',borderRadius:4,backgroundColor:c.surface2}}>
              <View style={{height:64*n/maximum,borderRadius:4,backgroundColor:i===selected?c.statusSuccess:c.accent}}/>
            </View>
            <Text style={{...caption,color:i===selected?c.accent:c.foregroundMuted}}>{String(i*3).padStart(2,'0')}</Text>
          </Pressable>)}
        </View>
        {selected!==undefined?<Text style={label}>{band(selected)}</Text>:null}
        {dates.length>1?<View style={{gap:6,marginTop:8}}>
          <Text style={heading}>{t('recent')}</Text>
          {dates.slice(1).map((at,i)=>({at,gap:at-dates[i]})).slice(-5).reverse().map(({at,gap})=>
            <View key={at} style={{...ui.row,justifyContent:'space-between'}}>
              <Text style={label}>{stamp(at)}</Text>
              <Text style={label}>{days(gap/day)}</Text>
            </View>)}
        </View>:null}
      </View>:null}
    </View>:null}
  </View>
}

function AccountsAtReset({host,data,now,showUsage}:{host:string;data:ResetSnapshot;now:number;showUsage:(id:string)=>void}) {
  const {t,c,panel,heading,label,caption,stamp}=useStyles()
  const dashboard=useDashboard(host,undefined,60_000).data
  const actions=useActions(host)
  const {duration,percent,resetLabel}=useFormat()
  const accounts=dashboard?.accounts.filter(a=>a.kind==='chatgpt' && ['ready','limited'].includes(a.status))??[]
  if (!accounts.length) return null
  return <View style={panel}>
    <View style={{...ui.wrap,justifyContent:'space-between'}}>
      <Text style={heading}>{t('accountTitle')}</Text>
      <Button compact icon="RefreshCw" label={t('refreshQuota')} busy={actions.refreshing} disabled={!dashboard?.proxy||actions.pending}
        onPress={()=>actions.run({type:'refresh'})}/>
    </View>
    {actions.error?<Notice warning>{actions.error}</Notice>:null}
    {accounts.map(account=>{
      const advice=resetAdvice(account,data.hint,now)
      const meters=quotaMeters(account,now,data.hint)
      return <View key={account.id} style={{gap:4,borderTopWidth:1,paddingTop:8,borderColor:c.border}}>
        <View style={{...ui.wrap,columnGap:14}}>
          <View style={{flexGrow:1,flexBasis:130,minWidth:0,gap:3}}>
            <Text numberOfLines={1} ellipsizeMode="middle" style={heading}>{accountName(account,accounts)}</Text>
            {account.updatedAt?<Text style={caption}>{t('fresh',{time:stamp(account.updatedAt)})}</Text>:null}
          </View>
          {meters.length?<View style={{...ui.row,flexBasis:300,flexGrow:1,flexShrink:1,gap:16}}>
            {meters.map(m=><View key={m.minutes} style={{...ui.grow,gap:5}}>
              <View style={{...ui.row,justifyContent:'space-between'}}>
                <Text style={{...label,color:m.target?c.accent:c.foregroundMuted}}>{duration(m.minutes,true)}</Text>
                <Text style={{...label,fontWeight:'600',color:c.foreground}}>{percent(m.value!)}</Text>
              </View>
              <View>
                <Bar value={m.value!} color={m.value!<20?c.statusWarning:c.statusSuccess}/>
                {m.marker!==undefined?<View style={{position:'absolute',top:-2,height:9,width:2,marginLeft:-1,
                  left:`${m.marker*100}%`,backgroundColor:c.foreground,borderRadius:1}}/>:null}
              </View>
              {m.target?<Text style={{...caption,color:c.accent}}>{t('by',{time:stamp(m.target)})}</Text>:null}
              {m.delta!==null?<Text style={caption}>{m.target?t('accountReset',{time:stamp(now+m.delta)}):resetLabel(now+m.delta,now)}</Text>:null}
              {m.ahead && advice!=='stale' && advice!=='refresh' && m.value!>0?
                <Text style={{...caption,color:c.statusWarning}}>{t('ahead',{n:m.ahead})}</Text>:null}
            </View>)}
          </View>:<Text style={label}>{t('noQuota')}</Text>}
          <Button compact label={t('usage')} icon="ChartColumn" onPress={()=>showUsage(account.id)}/>
        </View>
        {advice==='refresh'||advice==='stale'?<Text style={{...label,color:c.statusWarning}}>{t(advice==='refresh'?'check':'noQuota')}</Text>:null}
      </View>
    })}
  </View>
}

export function Resets({host,width,showUsage}:{host:string;width:number;showUsage:(id:string)=>void}) {
  const {c,t,stamp,caption,label,heading}=useStyles()
  const [now,setNow]=useState(Date.now)
  const visible=useContext(PageVisible)
  const rpc=useRpc(resetsRpc)
  const cache=useQueryClient()
  const key=['codex-console',host,'resets']
  const query=useQuery({queryKey:key,queryFn:()=>rpc({}),enabled:visible,retry:false,
    staleTime:({state})=>{
      const target=state.data?.hint?.target
      return target ? Math.max(0,Math.min(60_000,target-state.dataUpdatedAt)) : 60_000
    },
    refetchInterval:({state})=>{
      if (!visible) return false
      const remaining=(state.data?.hint?.target??0)-Date.now()
      return remaining>0?Math.min(remaining,2_147_483_647):resetPollInterval
    }})
  const update=useMutation({mutationFn:rpc,onSuccess:data=>cache.setQueryData(key,data)})
  const data=query.data
  useEffect(()=>{
    if (data) {
      setNow(Date.now())
      void cache.invalidateQueries({queryKey:['codex-console',host,'accounts']})
    }
  },[host,cache,data?.hint])
  useEffect(()=>{
    if (!visible) return
    setNow(Date.now())
    const id=setInterval(()=>setNow(Date.now()),30_000)
    return ()=>clearInterval(id)
  },[visible])
  const busy=query.isFetching||update.isPending
  const refreshing=useDelayedBusy(query.isFetching)
  const error=query.isError||update.isError
  return <ScrollView style={ui.grow} contentContainerStyle={{gap:12,paddingBottom:28}}>
    <View style={{...ui.wrap,justifyContent:'space-between'}}>
      <View style={{gap:3}}>
        <Text style={heading}>{t('title')}</Text>
        {data?.checkedAt?<Text style={caption}>{t('updated',{time:stamp(data.checkedAt)})}</Text>:null}
      </View>
      <View style={ui.wrap}>
        <Button compact={width<600} icon={data?.alerts?'BellOff':'Bell'} selected={data?.alerts}
          label={t(data?.alerts?'disable':'alerts')} disabled={busy||!data} busy={update.isPending&&update.variables?.alerts!==undefined}
          onPress={()=>update.mutate({alerts:!data?.alerts})}/>
        <Button compact={width<600} label={t('refresh')} icon="RefreshCw" disabled={busy}
          busy={refreshing||!!(update.isPending&&update.variables?.refresh)} onPress={()=>update.mutate({refresh:true})}/>
      </View>
    </View>
    {data?.alerts?<Notice icon="Bell">{t('alertInfo')}</Notice>:null}
    {error?<Notice warning>{t('failed')}</Notice>:null}
    {data?<View style={{gap:12}}>
      <View style={{...ui.wrap,columnGap:18}}>
        {data.sources.map(source=><View key={source.site} style={ui.wrap}>
          <SourceLink site={source.site}/>
          {source.status!=='ok'?<Text style={{...caption,color:c.statusWarning}}>{t(source.status)}</Text>:null}
        </View>)}
      </View>
      {!data.proxy?<Notice warning>{t('proxy')}</Notice>:null}
      {data.sources.some(s=>s.status!=='ok'&&s.at)?<Text style={label}>{t('cached')}</Text>:null}
      {data.checkedAt && !data.events.length?<Notice>{t('none')}</Notice>:null}
      <ResetOverview data={data} now={now} wide={width>=820}/>
      <AccountsAtReset host={host} data={data} now={now} showUsage={showUsage}/>
      {data.forecast?<ResetPatterns forecast={data.forecast} now={now}/>:null}
      {data.events.length||data.service?<ResetHistory events={data.events} now={now} service={data.service}/>:null}
    </View>:null}
  </ScrollView>
}
