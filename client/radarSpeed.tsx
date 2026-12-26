import { Icon } from '@getpaseo/plugin/client/ui'
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { RadarData } from '../shared/radar.ts'
import { Bar,Button,ui } from './ui.tsx'
import { useRadar } from './radarFormat.ts'

type Feed<K extends keyof RadarData>=NonNullable<RadarData[K]>
const matches=(model:string,query:string)=>model.toLowerCase().includes(query.trim().toLowerCase())

function SpeedTrend({points,spark,to}:{points?:[number,number|null][];spark:(number|null)[];to:number}) {
  const {t,c,caption,num,rate,label,stamp,lang}=useRadar()
  const [long,setLong]=useState(false)
  const [at,setAt]=useState<number>()
  const history=long && !!points?.length
  const series=history?points:spark.map((n,i):[number,number|null]=>[to-(spark.length-i)*15_000,n])
  const values=series.flatMap(([,n])=>n===null?[]:[n])
  const peak=Math.max(...values)
  const found=series.findIndex(([x])=>x===at)
  const i=found<0?series.length-1:found
  const latest=series[i]
  const showTime=(x:number)=>history?stamp(x):new Date(x).toLocaleTimeString(lang,{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})
  return <View style={{gap:8}}>
    <View style={{...ui.wrap,justifyContent:'space-between'}}>
      <Text style={caption}>{t(history?'speedTime':'sparkLabel')}</Text>
      {points?.length?<View style={ui.row}>{[false,true].map(x=>
        <Button key={String(x)} compact selected={x===history} label={t(x?'day':'five')} onPress={()=>{setLong(x);setAt(undefined)}}/>)}</View>:null}
    </View>
    {latest && values.length?<View style={{gap:6}}>
      <View style={{...ui.wrap,justifyContent:'space-between'}}>
        <Text style={{...label,fontWeight:'600',color:c.accent}}>{t('hour',{time:showTime(latest[0]),value:rate(latest[1])})}</Text>
        <Text style={caption}>{t('range',{low:num(Math.min(...values)),high:num(peak)})}</Text>
      </View>
      <View style={{flexDirection:'row',height:64,gap:1}}>
        {series.map(([x,n],j)=><Pressable key={x} accessibilityRole="button" accessibilityLabel={t('hour',{time:showTime(x),value:rate(n)})}
          accessibilityState={{selected:i===j}} onPress={()=>setAt(x)} onHoverIn={()=>setAt(x)}
          style={{...ui.grow,justifyContent:'flex-end',backgroundColor:c.surface2,borderRadius:3}}>
          {n!==null?<View style={{height:Math.max(2,n/Math.max(1,peak)*64),backgroundColor:c.accent,borderRadius:3,opacity:i===j?1:0.52}}/>:null}
        </Pressable>)}
      </View>
      <View style={ui.wrap}>
        <Button compact icon="ChevronLeft" label={t('prev')} disabled={i<=0} onPress={()=>setAt(series[i-1][0])}/>
        <Button compact icon="ChevronRight" label={t('next')} disabled={i>=series.length-1} onPress={()=>setAt(series[i+1][0])}/>
        <Button compact label={t('last')} onPress={()=>setAt(undefined)}/>
      </View>
    </View>:<Text style={caption}>{t('noSpeed')}</Text>}
  </View>
}

export function SpeedBoard({data,curves,query}:{data:Feed<'speed'>;curves?:RadarData['curves'];query:string}) {
  const {t,c,heading,caption,panel,label,name,rate,num,row,period}=useRadar()
  const [order,setOrder]=useState<'requests'|'speed'>('requests')
  const [selected,setSelected]=useState<string>()
  const rows=data.rows.filter(v=>matches(v.model,query)).sort((a,b)=>(b[order]??-1)-(a[order]??-1))
  const high=Math.max(1,...rows.map(v=>v.speed??0))
  return <View style={panel}>
    <View style={{...ui.wrap,justifyContent:'space-between'}}>
      <View style={{gap:4}}>
        <Text style={heading}>{t('speedTitle')}</Text>
        <Text style={caption}>{period(data)}</Text>
      </View>
      <View style={ui.wrap}>{(['requests','speed'] as const).map(key=>
        <Button compact key={key} label={t(key==='requests'?key:'speedLabel')} selected={key===order} onPress={()=>setOrder(key)}/>)}</View>
    </View>
    {rows.map(v=>{
      const active=selected===v.model
      const points=curves?.rows.find(item=>item.model===v.model)?.points
      return <View key={v.model} style={row}>
        <Pressable accessibilityRole="button" accessibilityLabel={name(v.model)} accessibilityState={{expanded:active}}
          style={{...ui.row,minHeight:46}} onPress={()=>setSelected(active?undefined:v.model)}>
          <View style={{...ui.grow,gap:4}}>
            <Text style={heading}>{name(v.model)}</Text>
            <View style={ui.wrap}>
              <Text style={caption}>{t('requestsN',{n:num(v.requests)})}</Text>
              {v.devices!==undefined?<Text style={caption}>{t('devices',{n:v.devices})}</Text>:null}
            </View>
          </View>
          <View style={{gap:6,width:'38%'}}>
            <Text style={{...label,color:c.accent,fontWeight:'600',textAlign:'right'}}>{rate(v.speed)}</Text>
            {v.speed!==null?<Bar color={c.accent} value={v.speed/high*100}/>:null}
          </View>
          <Icon name={active?'ChevronUp':'ChevronDown'} color={c.foregroundMuted} size={14}/>
        </Pressable>
        {active?<View style={{gap:10}}>
          {v.sources.length?<View style={ui.wrap}>
            <Text style={caption}>{t('sourceMix')}</Text>
            {v.sources.map(s=><Text style={label} key={s.name}>{s.name} · {num(s.requests)}</Text>)}
          </View>:null}
          <SpeedTrend points={points} spark={v.spark} to={data.to}/>
        </View>:null}
      </View>
    })}
    {!rows.length?<Text style={caption}>{t('none')}</Text>:null}
  </View>
}

export function UsageBoard({data,query}:{data:Feed<'usage'>;query:string}) {
  const {t,c,heading,caption,panel,label,name,rate,num,row,period,share}=useRadar()
  const [selected,setSelected]=useState<string>()
  const rows=data.rows.filter(v=>matches(v.model,query)).sort((a,b)=>b.requests-a.requests)
  const total=data.totals.requests
  return <View style={panel}>
    <Text style={heading}>{t('usageTitle')}</Text>
    <Text style={caption}>{period(data)}</Text>
    <View style={{...ui.wrap,columnGap:16}}>
      <Text style={heading}>{t('requestsN',{n:num(total)})}</Text>
      <Text style={{...heading,color:c.accent}}>{rate(data.totals.speed)}</Text>
      {data.totals.devices!=null?<Text style={label}>{t('devices',{n:num(data.totals.devices)})}</Text>:null}
    </View>
    {rows.map((v,i)=>{
      const active=(selected??rows[0]?.model)===v.model
      return <View key={v.model} style={{...row,gap:10}}>
        <Pressable style={{gap:7}} accessibilityRole="button" accessibilityState={{expanded:active}} accessibilityLabel={name(v.model)}
          onPress={()=>setSelected(active?'':v.model)}>
          <View style={ui.row}>
            <Text style={{...heading,...ui.grow}}>{i+1}. {name(v.model)}</Text>
            <Text style={label}>{rate(v.speed)}</Text>
            <Icon name={active?'ChevronUp':'ChevronDown'} color={c.foregroundMuted} size={14}/>
          </View>
          <Text style={caption}>{t('speedUsage',{requests:num(v.requests),share:share(v.requests,total)})}</Text>
          {total>0?<Bar value={100*v.requests/total} color={c.accent}/>:null}
        </Pressable>
        {active?<View style={{gap:8,padding:10,borderRadius:8,backgroundColor:c.surface0}}>
          <Text style={caption}>{t('usageMix')}</Text>
          {v.efforts.slice().sort((a,b)=>b.requests-a.requests).map(e=>
            <View key={e.effort} style={{gap:4}}>
              <View style={{...ui.wrap,justifyContent:'space-between'}}>
                <Text style={label}>{name(e.effort)} · {share(e.requests,v.requests)}</Text>
                <Text style={caption}>{num(e.requests)} · {rate(e.speed)}</Text>
              </View>
              <Bar color={c.statusSuccess} value={v.requests?100*e.requests/v.requests:0}/>
            </View>)}
        </View>:null}
      </View>
    })}
    {!rows.length?<Text style={caption}>{t('none')}</Text>:null}
  </View>
}

export function ModesBoard({data,query}:{data:Feed<'modes'>;query:string}) {
  const {t,c,heading,caption,panel,label,rate,num,row,period}=useRadar()
  const models=[...new Set(data.rows.map(s=>s.model))].filter(m=>matches(m,query))
  return <View style={panel}>
    <Text style={heading}>{t('modesTitle')}</Text>
    <Text style={caption}>{period(data)}</Text>
    <Text style={label}>{t('speedCompare')}</Text>
    {models.map(model=>{
      const rows=data.rows.filter(s=>s.model===model)
      const high=Math.max(...rows.map(s=>s.speed??0),1)
      return <View key={model} style={{...row,gap:10}}>
        <Text style={heading}>{model}</Text>
        <View style={{...ui.wrap,gap:12,alignItems:'flex-start'}}>
          {rows.map(v=><View key={v.mode} style={{...ui.grow,flexBasis:126,gap:6}}>
            <View style={ui.wrap}>
              <Text style={label}>{t(v.mode)}</Text>
              {v.ratio!==null && v.mode!=='standard'?<Text style={{...heading,color:c.accent}}>{num(v.ratio,2)}×</Text>:null}
            </View>
            <Bar value={100*(v.speed??0)/high} color={v.mode==='standard'?c.foregroundMuted:c.accent}/>
            <Text style={label}>{rate(v.speed)}</Text>
            <Text style={caption}>{t('devices',{n:v.devices})}</Text>
          </View>)}
        </View>
      </View>
    })}
    {!models.length?<Text style={caption}>{t('none')}</Text>:null}
  </View>
}
