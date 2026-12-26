import { useRpc } from '@getpaseo/plugin/client'
import { Icon, ScrollView, TextInput } from '@getpaseo/plugin/client/ui'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useContext, useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import { radarRpc,type RadarKey,type RadarData } from '../shared/radar.ts'
import type { Benchmarks } from '../shared/benchmarks.ts'
import { PageVisible } from './data.ts'
import { Page } from './page.tsx'
import { SourceLink } from './resetNote.tsx'
import { Bar,Button,Notice,ui,useDelayedBusy } from './ui.tsx'
import { useRadar } from './radarFormat.ts'
import { RadarBoard } from './radarBoard.tsx'
import { CommunityQuota } from './radarCommunity.tsx'
import { SpeedBoard,UsageBoard,ModesBoard } from './radarSpeed.tsx'

const views=['board','speed','modes','usage','ratings','quotas','news'] as const
type ViewId=typeof views[number]
const periods:Partial<Record<RadarKey,number>>={speed:30,progress:60,usage:60,quotas:60,history:900,benchmarks:900,trends:1800}
const sections:Record<ViewId,RadarKey[]>={board:['benchmarks','trends','progress'],speed:['speed','curves'],usage:['usage'],
  ratings:['ratings'],modes:['modes'],news:['benchmarks','alerts'],quotas:['quotas','history']}

function useFeed(host:string,key:RadarKey|undefined) {
  const visible=useContext(PageVisible)
  const rpc=useRpc(radarRpc)
  const client=useQueryClient()
  const refresh=useRef(false)
  const interval=1000*(key && periods[key] || 300)
  const state=useQuery({
    queryKey:['codex-console',host,'radar',key],enabled:visible&&!!key,retry:false,
    staleTime:interval-1000,refetchInterval:visible&&key?interval:false,
    queryFn:async()=>{
      const force=refresh.current
      refresh.current=false
      const result=await rpc({section:key!,refresh:force})
      if (result.status==='disabled') void client.invalidateQueries({queryKey:['codex-console',host,'controls']})
      return result
    },
  })
  return {key,data:state.data,busy:state.isFetching,failed:state.isError,refresh:()=>{
    if (key && !state.isFetching) {refresh.current=true;void state.refetch()}
  }}
}

function Ratings({data,query}:{data:NonNullable<RadarData['ratings']>;query:string}) {
  const {c,t,heading,label,caption,num,period,panel,row}=useRadar()
  const [rated,setRated]=useState(true)
  const [byVotes,setByVotes]=useState(false)
  const [limit,setLimit]=useState(12)
  const rows=data.rows.filter(v=>(!rated || v.count>0) && (v.model+' '+v.effort).toLowerCase().includes(query.toLowerCase().trim()))
    .sort((a,b)=>byVotes?b.count-a.count:(b.average??-1)-(a.average??-1)||b.count-a.count)
  return <View style={panel}>
    <Text style={caption}>{period(data)}</Text>
    <View style={{...ui.wrap,justifyContent:'space-between'}}>
      <View style={ui.wrap}>{[true,false].map(x=><Button compact key={String(x)} selected={x===rated}
        label={t(x?'scored':'all')} onPress={()=>setRated(x)}/>)}</View>
      <View style={ui.wrap}>{[false,true].map(x=><Button compact key={String(x)} selected={x===byVotes}
        label={t(x?'voteCount':'score')} onPress={()=>setByVotes(x)}/>)}</View>
    </View>
    {rows.slice(0,limit).map(r=><View key={r.model+'/'+r.effort} style={row}>
      <View style={{...ui.wrap,justifyContent:'space-between'}}>
        <Text style={heading}>{r.model} · {r.effort}</Text>
        {r.average===null?<Text style={caption}>{t('unrated')}</Text>:<View style={ui.row}>
          <Text style={caption}>{t('votes',{n:num(r.count)})}</Text>
          <Text style={{...label,fontWeight:'600',color:c.accent}}>{num(r.average,2)} / 10</Text>
        </View>}
      </View>
      {r.average!==null?<Bar value={r.average*10} color={c.accent}/>:null}
    </View>)}
    {!rows.length?<Text style={caption}>{t(query?'none':'noVotes')}</Text>:null}
    {rows.length>limit?<Button label={t('more')} onPress={()=>setLimit(limit+16)}/>:null}
  </View>
}

function Updates({data,alerts}:{data:Benchmarks;alerts?:RadarData['alerts']}) {
  const {t,c,lang,panel,row,heading,label,caption,stamp}=useRadar()
  const [featured,setFeatured]=useState(false)
  const posts=featured?data.news.filter(v=>v.featured):data.news
  return <>
    {alerts?<View style={panel}>
      <View style={{...ui.wrap,justifyContent:'space-between'}}>
        <Text style={heading}>{t('alerts')}</Text>
        {alerts.at?<Text style={caption}>{stamp(alerts.at)}</Text>:null}
      </View>
      {!alerts.rows.length?<Text style={caption}>{t('noDrops')}</Text>:null}
      {alerts.rows.map((item,i)=><View key={i} style={{...ui.wrap,...row}}>
        <Text style={heading}>{[item.model,item.effort,item.score].filter(x=>x!=null).join(' · ')}</Text>
        {([24,48] as const).map(hours=>{
          const n=hours===24?item.drop24:item.drop48
          return n!=null && n>0?<Text key={hours} style={{...label,color:c.statusWarning}}>{t('drop',{hours,n:Math.round(n*10)/10})}</Text>:null
        })}
      </View>)}
    </View>:null}
    {data.recommendations.length?<View style={panel}>
      <Text style={heading}>{t('recommend')}</Text>
      {data.recommendations.map((item,i)=><View key={i} style={{...ui.wrap,justifyContent:'space-between'}}>
        <Text style={caption}>{item.title}</Text>
        <Text selectable style={label}>{item.model}</Text>
      </View>)}
    </View>:null}
    <View style={panel}>
      <View style={ui.wrap}>
        <Button compact label={t('stories')} selected={!featured} onPress={()=>setFeatured(false)}/>
        <Button compact label={t('featured')} selected={featured} onPress={()=>setFeatured(true)}/>
      </View>
      {posts.map((item,i)=><View key={i} style={row}>
        <Text selectable style={heading}>{item.title[lang]}</Text>
        {item.summary?<Text selectable style={{...label,color:c.foregroundMuted,lineHeight:label.fontSize+6}}>{item.summary[lang]}</Text>:null}
        <View style={{...ui.wrap,justifyContent:'space-between'}}>
          <Text style={caption}>{stamp(item.at)}</Text>
          {item.url?<SourceLink url={item.url} title={t('open')}/>:null}
        </View>
      </View>)}
    </View>
  </>
}

export function ModelRadar({host,width}:{host:string;width:number}) {
  const [view,setView]=useState<ViewId>('board')
  return <View style={ui.grow}>
    {views.map(key=><Page key={key} visible={view===key}>
      <RadarSection host={host} width={width} view={key} select={setView}/>
    </Page>)}
  </View>
}

function RadarSection({host,width,view,select}:{host:string;width:number;view:ViewId;select:(id:ViewId)=>void}) {
  const {t,c,heading,caption,label,stamp}=useRadar()
  const [search,setSearch]=useState('')
  const [daily,setDaily]=useState(false)
  const [main,second,third]=sections[view]
  const primary=useFeed(host,view==='ratings' && daily?'daily':main)
  const secondary=useFeed(host,second)
  const extra=useFeed(host,third)
  const active=[primary,secondary,extra].filter(f=>f.key)
  const busy=active.some(f=>f.busy)
  const refreshing=useDelayedBusy(busy)
  const data:RadarData={...primary.data?.data,...secondary.data?.data,...extra.data?.data}
  const ratings=data.daily??data.ratings
  const updated=primary.data?.at
  const compact=width<760
  const visible=useContext(PageVisible)
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    if (!visible||view!=='quotas') return
    setNow(Date.now())
    const timer=setInterval(()=>setNow(Date.now()),30_000)
    return ()=>clearInterval(timer)
  },[visible,view])
  const issue=active.find(f=>f.failed||f.data&&f.data.status!=='ok')
  const status=issue?.data?.status
  const error=()=>{
    if (!issue?.key) return
    if (status==='disabled' || status==='proxy') return t(status)
    const source=t(issue.key==='benchmarks'?'board':issue.key)
    return issue.data?.at?t('stale',{source,time:stamp(issue.data.at)}):t('error',{source})
  }
  return <ScrollView style={ui.grow} contentContainerStyle={{gap:12,paddingBottom:32}} keyboardShouldPersistTaps="handled">
    <View style={{...ui.wrap,justifyContent:'space-between'}}>
      <View style={{gap:3}}>
        <View style={ui.wrap}>
          <Icon name="Radar" color={c.accent} size={18}/>
          <Text style={heading}>{t('title')}</Text>
          {updated?<Text style={caption}>{t('updated',{time:stamp(updated)})}</Text>:null}
        </View>
        <SourceLink url="https://codexradar.com/" title={t('source')}/>
      </View>
      <Button compact={compact} icon="RefreshCw" disabled={busy} busy={refreshing} label={t('refresh')} onPress={()=>active.forEach(f=>f.refresh())}/>
    </View>
    <View style={ui.wrap}>{views.map(key=><Button key={key} compact={compact} label={t(key)}
      selected={view===key} primary={view===key} onPress={()=>select(key)}/>)}</View>
    {view!=='quotas'&&view!=='news'?<View style={{...ui.wrap,justifyContent:'space-between'}}>
      <View style={{...ui.row,flexGrow:1,flexShrink:1,flexBasis:180,maxWidth:compact?undefined:360,minHeight:38,paddingHorizontal:10,
        borderWidth:1,borderRadius:8,borderColor:c.border,backgroundColor:c.surface1}}>
        <Icon name="Search" size={15} color={c.foregroundMuted}/>
        <TextInput style={{...label,...ui.grow,minHeight:36}} accessibilityLabel={t('search')} placeholder={t('search')}
          value={search} onChangeText={setSearch} autoCorrect={false} autoCapitalize="none" placeholderTextColor={c.foregroundMuted}/>
        {search?<Button compact label={t('clear')} onPress={()=>setSearch('')}/>:null}
      </View>
      {view==='ratings'?<View style={ui.wrap}>{[false,true].map(day=>
        <Button key={String(day)} compact label={t(day?'day':'week')} selected={day===daily} onPress={()=>setDaily(day)}/>)}</View>:null}
    </View>:null}
    {issue?<Notice warning>{error()}</Notice>:null}
    {view==='board' && data.benchmarks?<RadarBoard data={data.benchmarks} trends={data.trends} progress={data.progress} query={search} compact={compact}/>:null}
    {view==='speed' && data.speed?<SpeedBoard data={data.speed} curves={data.curves} query={search}/>:null}
    {view==='usage' && data.usage?<UsageBoard data={data.usage} query={search}/>:null}
    {view==='modes' && data.modes?<ModesBoard data={data.modes} query={search}/>:null}
    {view==='ratings' && ratings?<Ratings data={ratings} query={search}/>:null}
    {view==='quotas' && data.quotas?<CommunityQuota quotas={data.quotas} history={data.history} now={now}/>:null}
    {view==='news' && data.benchmarks?<Updates data={data.benchmarks} alerts={data.alerts}/>:null}
  </ScrollView>
}
