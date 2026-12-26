import { defineTranslations, useTranslation } from '@getpaseo/plugin/client'
import { Icon } from '@getpaseo/plugin/client/ui'
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { Benchmark, Benchmarks, Trends } from '../shared/benchmarks.ts'
import type { RadarData } from '../shared/radar.ts'
import en from './locales/radarBoard/en.json'
import zhCN from './locales/radarBoard/zh-CN.json'
import { Bar, Button, ui, useTheme } from './ui.tsx'
import { useFormat } from './format.ts'

const labels=defineTranslations({resources:{en,'zh-CN':zhCN}})
const effortOrder=['low','medium','high','xhigh','max','ultra','persistent']
const fourWeights={combined:60,pompeii:45,pelican:22.5,candy:22.5}
const metrics=['score','cost','time','composite'] as const
type Metric=typeof metrics[number]
type Sort=Metric|'model'|'effort'
type Props={data:Benchmarks;trends?:Trends;progress?:RadarData['progress'];compact:boolean;query:string}
type Series=Trends['series'][number]['points']
type Entry={key:string;row:Benchmark;score:number;cost?:number;time?:number;composite?:number}

function useBoard() {
  const {t,locale}=useTranslation(labels)
  const {c,small,tiny,base,large}=useTheme()
  const {stamp}=useFormat()
  const decimal=(n:number,digits=2)=>n.toLocaleString(locale,{maximumFractionDigits:digits})
  const duration=(sec:number)=>{
    if (sec<60) return t('seconds',{n:decimal(sec,1)})
    if (sec<3600) return t('minutes',{n:decimal(sec/60,1)})
    const minutes=Math.round(sec/60)
    return t('hours',{h:Math.floor(minutes/60),m:minutes%60})
  }
  const fmt=(metric:Metric,n?:number)=>{
    if (n===undefined) return '—'
    if (metric==='time') return duration(n)
    if (metric==='cost') return n.toLocaleString(locale,{style:'currency',currency:'USD',maximumFractionDigits:n<1?4:2})
    return decimal(n,metric==='score'?2:5)
  }
  const heading={...ui.num,fontSize:base,color:c.foreground,fontWeight:'600' as const}
  const label={...ui.num,fontSize:small,color:c.foreground}
  const caption={...ui.num,fontSize:tiny,color:c.foregroundMuted}
  return {t,locale,c,small,large,stamp,fmt,heading,label,caption}
}

function ScoreHistory({points}:{points:Series}) {
  const {c,t,fmt,stamp,label,caption}=useBoard()
  const [at,setAt]=useState<number>()
  const [width,setWidth]=useState(0)
  const found=points.findIndex(p=>p[0]===at)
  const index=found<0?points.length-1:found
  const active=points[index]
  const first=points[0],last=points[points.length-1]
  const min=Math.min(...points.map(p=>p[1])),max=Math.max(...points.map(p=>p[1]))
  const x=(time:number)=>first===last?width/2:5+(time-first[0])*(width-10)/(last[0]-first[0])
  const y=(score:number)=>min===max?36:6+(max-score)*60/(max-min)
  const step=(direction:1|-1)=>{
    const next=points[index+direction]
    return <Pressable accessibilityRole="button" accessibilityLabel={t(direction===1?'next':'previous')}
      disabled={!next} accessibilityState={{disabled:!next}} onPress={()=>setAt(next[0])}
      style={{width:32,height:32,justifyContent:'center',alignItems:'center',opacity:next?1:0.35}}>
      <Icon name={direction===1?'ChevronRight':'ChevronLeft'} size={16} color={c.foreground}/>
    </Pressable>
  }
  return <View style={{gap:4}}>
    <View style={{...ui.wrap,justifyContent:'space-between'}}>
      <Text style={{...label,fontWeight:'600'}}>{t('trend')}</Text>
      <Text style={caption}>{t('limits',{min:fmt('score',min),max:fmt('score',max)})}</Text>
    </View>
    <View style={{height:72}} onLayout={e=>setWidth(Math.round(e.nativeEvent.layout.width))}>
      {[6,36,66].map(top=><View key={top} style={{position:'absolute',top,left:0,right:0,height:1,backgroundColor:c.border}}/>)}
      {width>10?<View style={{position:'absolute',left:x(active[0]),top:0,bottom:0,width:1,backgroundColor:c.foregroundMuted}}/>:null}
      {width>10?points.map(([time,score,segment],i)=>{
        const before=points[i-1],next=points[i+1]
        const px=x(time),py=y(score)
        const dx=before?px-x(before[0]):0,dy=before?py-y(before[1]):0
        const length=Math.hypot(dx,dy)
        const radius=i===index?4:2
        return <View key={time} pointerEvents="box-none" style={{position:'absolute',top:0,bottom:0,left:0,right:0}}>
          {before?.[2]===segment?<View pointerEvents="none" style={{position:'absolute',width:length,height:2,
            left:px-(dx+length)/2,top:py-dy/2-1,backgroundColor:c.accent,
            transform:[{rotate:Math.atan2(dy,dx)+'rad'}]}}/>:null}
          <View pointerEvents="none" style={{position:'absolute',left:px-radius,top:py-radius,width:2*radius,
            height:2*radius,borderRadius:radius,backgroundColor:i===index?c.foreground:c.accent}}/>
          <Pressable accessibilityRole="button" accessibilityState={{selected:i===index}}
            accessibilityLabel={t('point',{time:stamp(time),score:fmt('score',score)})}
            onPress={()=>setAt(time)} onHoverIn={()=>setAt(time)} onFocus={()=>setAt(time)}
            style={{position:'absolute',top:0,bottom:0,left:before?px-dx/2:0,right:next?width-(px+x(next[0]))/2:0}}/>
        </View>
      }):null}
    </View>
    <View style={{...ui.row,justifyContent:'space-between'}}>
      {step(-1)}
      <Text style={{...label,flexShrink:1,textAlign:'center'}}>{t('point',{time:stamp(active[0]),score:fmt('score',active[1])})}</Text>
      {step(1)}
    </View>
  </View>
}

function Details({entry,trade,points,baseline,choose}:{
  entry:Entry;trade:boolean;points?:Series;baseline?:Entry;choose:()=>void
}) {
  const {row}=entry
  const {t,c,fmt,label,caption}=useBoard()
  const selected=baseline===entry
  const tests=row.tests.flatMap(test=>{
    if (!trade) return [test]
    const key=test.task
    if (key==='nailong') return []
    return [{...test,weight:fourWeights[key]}]
  })
  const frontier=row.four?.frontier??[]
  return <View style={{gap:12,backgroundColor:c.surface0,padding:10,borderRadius:9}}>
    <View style={{...ui.wrap,justifyContent:'space-between'}}>
      {!trade && row.average!=null?<Text style={caption}>{t('average',{n:fmt('score',row.average)})}</Text>:null}
      {trade && frontier.length?<Text style={caption}>{t('frontier')} · {frontier.map(k=>t(k)).join(' / ')}</Text>:null}
      {!selected?<Button compact label={t('pickTier')} onPress={choose}/>:null}
    </View>
    {baseline && !selected?<View style={{gap:4}}>
      <Text style={caption}>{t('delta',{name:baseline.row.model+' · '+baseline.row.effort})}</Text>
      <View style={{...ui.wrap,columnGap:16}}>
        {metrics.map(key=>{
          const a=entry[key],b=baseline[key]
          if (a==null || b==null) return null
          const good=key==='score'?a>b:a<b
          return <Text key={key} style={{...label,color:a===b?c.foregroundMuted:good?c.statusSuccess:c.statusWarning}}>
            {t(key)} {a===b?'':a>b?'+':'−'}{fmt(key,Math.abs(a-b))}
          </Text>
        })}
      </View>
    </View>:null}
    {tests.length?<View style={{gap:8}}>
      <Text style={{...label,fontWeight:'600'}}>{t('byTask')}</Text>
      {tests.map(test=><View key={test.task} style={{gap:4}}>
        <View style={{...ui.wrap,justifyContent:'space-between'}}>
          <Text style={label}>{t(test.task)} · {fmt('score',test.percent*test.weight/100)} / {test.weight}</Text>
          <Text style={caption}>{fmt('cost',test.cost)} · {fmt('time',test.seconds)}</Text>
        </View>
        <Bar value={test.percent} color={c.accent}/>
      </View>)}
    </View>:null}
    {points?.length?<ScoreHistory points={points}/>:null}
  </View>
}

function entries(rows:Benchmark[],trade:boolean) {
  return rows.flatMap<Entry>(row=>{
    const key=row.model+'/'+row.effort
    const four=row.four
    if (!trade) return [{key,row,score:row.score,cost:row.cost,time:row.seconds}]
    if (!four) return []
    return [{key,row,score:four.score,cost:four.cost,time:four.minutes==null?undefined:four.minutes*60,composite:four.composite}]
  })
}

function order(a:Entry,b:Entry,sort:Sort,reverse:boolean) {
  if (sort==='model') return a.row.model.localeCompare(b.row.model)*(reverse?-1:1) || b.score-a.score
  if (sort==='effort') return (effortOrder.indexOf(a.row.effort)-effortOrder.indexOf(b.row.effort))*(reverse?-1:1) || b.score-a.score
  const left=a[sort],right=b[sort]
  if (left==null || right==null) return Number(left==null)-Number(right==null)
  return (left-right)*(reverse?-1:1) || b.score-a.score
}

export function RadarBoard({data,trends,progress,compact,query}:Props) {
  const {c,t,locale,stamp,fmt,heading,label,caption,large}=useBoard()
  const [trade,setTrade]=useState(false)
  const [sort,setSort]=useState<Sort>('score')
  const [reverse,setReverse]=useState(true)
  const [filter,setFilter]=useState(false)
  const [frontier,setFrontier]=useState(false)
  const [model,setModel]=useState('')
  const [effort,setEffort]=useState('')
  const [selected,setSelected]=useState('')
  const [reference,setReference]=useState('')
  const [limit,setLimit]=useState(12)
  const list=entries(data.rows,trade)
  const models=[...new Set(list.map(x=>x.row.model))].sort()
  const efforts=[...new Set(list.map(x=>x.row.effort))].sort((a,b)=>effortOrder.indexOf(a)-effortOrder.indexOf(b))
  const active=!!(model || effort)
  const criterion=sort==='cost'||sort==='time'||sort==='composite'?sort:undefined
  const match=query.trim().toLowerCase()
  const candidates=list.filter(({row})=>(!model || row.model===model) && (!effort || effort===row.effort)
    && row.model.toLowerCase().includes(match)
    && (!frontier || (trade?row.four?.frontier.some(k=>!criterion || k===criterion):row.pick)))
    .sort((a,b)=>order(a,b,sort,reverse))
  const baseline=list.find(x=>x.key===reference)
  const sortKeys:Sort[]=['score','cost','time',...(trade?['composite' as const]:[]),'model','effort']
  const toggle=(next:boolean)=>{
    if (trade===next) return
    setTrade(next);setSort('score');setReverse(true);setFrontier(false);setLimit(12);setSelected('')
  }
  const panel={...ui.panel,borderColor:c.border,backgroundColor:c.surface1,padding:compact?10:14}
  const choice=(id:'model'|'effort',options:string[],value:string,set:(value:string)=>void)=>
    <View style={ui.wrap}>
      <Text style={caption}>{t(id)}</Text>
      {['',...options].map(name=><Button compact key={name} selected={value===name} label={name||t('all')}
        onPress={()=>{set(value===name?'':name);setLimit(12)}}/>)}
    </View>
  const summary=(key:'score'|'cost'|'time',title:'top'|'cheap'|'fast')=>{
    const item=candidates.filter(entry=>entry[key]!=null).sort((a,b)=>order(a,b,key,key==='score'))[0]
    if (!item) return null
    return <View key={key} style={compact?ui.row:{...ui.grow,gap:3}}>
      <Text style={{...caption,width:compact?76:undefined}}>{t(title)}</Text>
      <Text style={{...heading,fontSize:compact?label.fontSize:large,color:key==='score'?c.accent:c.foreground}}>{fmt(key,item[key])}</Text>
      <Text style={{...caption,...(compact?{...ui.grow,textAlign:'right' as const}:{})}}>{item.row.model} · {item.row.effort}</Text>
    </View>
  }
  return <View style={panel}>
    <View style={{...ui.wrap,justifyContent:'space-between'}}>
      <View style={ui.wrap}>
        <Button compact selected={!trade} primary={!trade} label={t(data.tasks===5?'five':'four')} onPress={()=>toggle(false)}/>
        {data.rows.some(row=>row.four)?<Button compact selected={trade} primary={trade} label={t('trade')} onPress={()=>toggle(true)}/>:null}
      </View>
      <Text style={caption}>{t('summary',{models:models.length,tiers:list.length})}</Text>
    </View>
    <View style={{...ui.wrap,columnGap:12,justifyContent:'space-between'}}>
      <Text style={label}>{trade?t('unit'):t('total',{n:data.tasks})}</Text>
      {data.at && !trade?<Text style={caption}>{data.startedAt?t('interval',{start:stamp(data.startedAt),end:stamp(data.at)}):t('at',{time:stamp(data.at)})}</Text>:null}
    </View>
    {progress && progress.graded<progress.total?<View style={{gap:6}}>
      <Text style={caption}>{t('progress',{done:progress.answered,graded:progress.graded,total:progress.total})}</Text>
      <Bar value={100*progress.graded/progress.total} color={c.accent}/>
    </View>:null}
    {candidates.length?<View style={{flexDirection:compact?'column':'row',gap:compact?6:12,backgroundColor:c.surface0,padding:10,borderRadius:9}}>
      {summary('score','top')}{summary('cost','cheap')}{summary('time','fast')}
    </View>:null}
    <View style={ui.wrap}>
      {sortKeys.map(key=><Button key={key} compact label={t(key)}
        icon={sort===key?(reverse?'ArrowDown':'ArrowUp'):undefined} selected={sort===key}
        onPress={()=>{setSort(key);setReverse(sort===key?!reverse:key==='score');setLimit(12)}}/>)}
      <Button compact icon="SlidersHorizontal" label={t('filter')} selected={filter||active} onPress={()=>setFilter(!filter)}/>
      {(trade || list.some(item=>item.row.pick))?<Button compact label={t(trade?'frontier':'pick')} selected={frontier}
        onPress={()=>{setFrontier(!frontier);setLimit(12)}}/>:null}
      <Text style={caption}>{t('tiers',{n:candidates.length})}</Text>
    </View>
    {trade && frontier?<Text style={caption}>{criterion?t('frontierInfo',{name:t(criterion)}):t('frontierAll')}</Text>:null}
    {filter?<View style={{gap:8}}>
      {choice('model',models,model,setModel)}
      {choice('effort',efforts,effort,setEffort)}
    </View>:null}
    {active?<View style={ui.wrap}>
      <Text style={label}>{[model,effort].filter(Boolean).join(' · ')}</Text>
      <Button compact label={t('reset')} onPress={()=>{setModel('');setEffort('')}}/>
    </View>:null}
    {baseline?<View style={ui.wrap}>
      <Text style={label}>{t('baseline',{name:baseline.row.model+' · '+baseline.row.effort})}</Text>
      <Button compact label={t('clearTier')} onPress={()=>setReference('')}/>
    </View>:null}
    {!candidates.length?<Text style={label}>{t('empty')}</Text>:null}
    {candidates.slice(0,limit).map((entry,index)=>{
      const {row,key,score}=entry
      const open=selected===key
      const series=open?trends?.series.find(s=>s.model===row.model && s.effort===row.effort):undefined
      const suffix=trade?' · '+t('composite')+' '+fmt('composite',entry.composite):''
      return <View key={key} style={{borderTopWidth:1,borderColor:c.border,paddingTop:8,gap:8}}>
        <Pressable accessibilityRole="button" accessibilityState={{expanded:open}}
          accessibilityLabel={t('details',{model:row.model,effort:row.effort,score:fmt('score',score)})}
          onPress={()=>setSelected(open?'':key)}
          style={({pressed})=>({...ui.row,minHeight:40,opacity:pressed?0.65:1})}>
          <Text style={{...caption,width:compact?19:26,textAlign:'center'}}>{index+1}</Text>
          <View style={{...ui.grow,gap:5}}>
            <View style={{...ui.wrap,columnGap:8}}>
              <Text style={{...heading,flexShrink:1,color:open?c.accent:c.foreground}}>{row.model}</Text>
              <Text style={{...caption,backgroundColor:c.surface2,paddingHorizontal:6,paddingVertical:2,borderRadius:5,color:c.foreground}}>{row.effort}</Text>
            </View>
            {compact?<Text style={caption}>{fmt('cost',entry.cost)} · {fmt('time',entry.time)}{suffix}</Text>:null}
          </View>
          {!compact?<View style={{...ui.grow,gap:5}}>
            <Text style={caption}>{fmt('cost',entry.cost)} · {fmt('time',entry.time)}{suffix}</Text>
            <Bar value={score/1.5} color={c.accent}/>
          </View>:null}
          <View style={{width:56,alignItems:'flex-end',gap:4}}>
            <Text style={{...heading,color:c.accent}}>{fmt('score',score)}</Text>
            {compact?<View style={{width:'100%'}}><Bar value={score/1.5} color={c.accent}/></View>:null}
          </View>
          <Icon name={open?'ChevronUp':'ChevronDown'} size={15} color={c.foregroundMuted}/>
        </Pressable>
        {open?<Details entry={entry} trade={trade} points={series?.points} baseline={baseline}
          choose={()=>setReference(baseline===entry?'':key)}/>:null}
      </View>
    })}
    {candidates.length>limit?<Button compact label={t('more')} onPress={()=>setLimit(limit+16)}/>:null}
    {data.note && !trade?<Text style={caption}>{data.note[locale.startsWith('zh')?'zh':'en']}</Text>:null}
  </View>
}
