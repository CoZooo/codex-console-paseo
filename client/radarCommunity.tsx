import { defineTranslations, useTranslation } from '@getpaseo/plugin/client'
import { Icon } from '@getpaseo/plugin/client/ui'
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { RadarData } from '../shared/radar.ts'
import { acceptsWindow } from '../shared/quota.ts'
import { useFormat } from './format.ts'
import { Bar, Button, ui, useTheme } from './ui.tsx'
import en from './locales/radarCommunity/en.json'
import zhCN from './locales/radarCommunity/zh-CN.json'

const labels=defineTranslations({resources:{en,'zh-CN':zhCN}})
type Quotas=NonNullable<RadarData['quotas']>
type Quota=Quotas['rows'][number]
type History=NonNullable<RadarData['history']>
const plans=['prolite','pro','promax'] as const
const breakdown=['observedTotalTokens','inputTokens','cachedInputTokens','outputTokens','reasoningTokens'] as const

function useCommunity(){
  const {t,locale}=useTranslation(labels)
  const {stamp}=useFormat()
  const {c,base,title,small,tiny}=useTheme()
  const usd=(value:number)=>value.toLocaleString(locale,{style:'currency',currency:'USD'})
  const plan=(id:string)=>Object.prototype.hasOwnProperty.call(en.plans,id)
    ?t(`plans.${id as keyof typeof en.plans}`):id.replace(/_/g,' ')
  const panel={...ui.panel,backgroundColor:c.surface1,borderColor:c.border}
  const heading={fontSize:base,color:c.foreground,fontWeight:'600' as const}
  const label={...ui.num,fontSize:small,color:c.foreground}
  const caption={...ui.num,fontSize:tiny,color:c.foregroundMuted}
  return {t,locale,c,title,stamp,plan,usd,panel,heading,label,caption}
}

function Quote({row,now}:{row:Quota;now:number}) {
  const {t,c,locale,stamp,plan,heading,label,caption,usd,title}=useCommunity()
  const [expanded,setExpanded]=useState(false)
  const expired=row.until<=now
  const priced=!expired && row.median!=null
  const tokens=row.tokenUsage
  const mix=[...row.mix]
  if (row.otherShare) mix.push({model:t('other'),share:row.otherShare})
  const metric=(name:string,value:string)=><View key={name} style={{...ui.wrap,justifyContent:'space-between',columnGap:12}}>
    <Text style={caption}>{name}</Text>
    <Text selectable style={label}>{value}</Text>
  </View>
  return <View style={{flexGrow:1,flexBasis:280,minWidth:0,borderColor:expanded?c.accent:c.border,
    backgroundColor:c.surface0,borderWidth:1,borderRadius:10,padding:12,gap:7}}>
    <Pressable accessibilityRole="button" accessibilityLabel={plan(row.plan)} accessibilityState={{expanded}}
      onPress={()=>setExpanded(!expanded)} style={{gap:7}}>
      <View style={ui.row}>
        <Text style={{...ui.grow,...heading}}>{plan(row.plan)}</Text>
        <Icon name={expanded?'ChevronUp':'ChevronDown'} color={c.foregroundMuted} size={16}/>
      </View>
      <View style={ui.wrap}>
        <Text style={{...label,fontWeight:'600',fontSize:priced?title:label.fontSize,color:priced?c.accent:c.foregroundMuted}}>
          {priced?usd(row.median!):t(expired?'stale':'noPrice')}
        </Text>
        {priced?<Text style={caption}>{t('median')}</Text>:null}
      </View>
      {priced && row.low!=null && row.high!=null?metric(t('range'),usd(row.low)+' – '+usd(row.high)):null}
      <View style={{...ui.wrap,justifyContent:'space-between'}}>
        <Text style={caption}>{t('samples',{n:row.samples})}</Text>
        <Text style={caption}>{t('updated',{time:stamp(row.at)})}</Text>
      </View>
    </Pressable>
    {expanded?<View style={{borderTopWidth:1,borderColor:c.border,paddingTop:8,gap:7}}>
      <View style={ui.wrap}>
        {row.reported!=null?<Text style={caption}>{t('reported',{n:row.reported})}</Text>:null}
        {row.eligible!=null?<Text style={caption}>{t('eligible',{n:row.eligible})}</Text>:null}
        {priced?<Text style={caption}>{t('deadline',{time:stamp(row.until)})}</Text>:null}
      </View>
      {priced && row.mean!=null?metric(t('mean'),usd(row.mean)):null}
      {priced && mix.length?<View style={{gap:6}}>
        <Text style={heading}>{t('mixture')}</Text>
        {mix.map(({model,share},i)=><View key={i} style={{gap:3}}>
          {metric(model,share.toLocaleString(locale,{style:'percent',maximumFractionDigits:2}))}
          <Bar value={100*share} color={c.accent}/>
        </View>)}
      </View>:null}
      {priced && tokens && tokens.measuredSamples>0 && breakdown.some(k=>tokens[k]!=null)?<View style={{gap:4}}>
        <Text style={heading}>{t('total',{n:tokens.measuredSamples})}</Text>
        {breakdown.map(k=>tokens[k]!=null?metric(t(`breakdown.${k}`),tokens[k].toLocaleString(locale)):null)}
      </View>:null}
    </View>:null}
  </View>
}

function QuotaChart({history}:{history:History}) {
  const {c,t,usd,plan,stamp,heading,label,caption}=useCommunity()
  const [column,setColumn]=useState(0)
  const [cursor,setCursor]=useState<number>()
  const [width,setWidth]=useState(0)
  const points=history.rows.map(({at,values})=>({at,amount:values[column]}))
  const values=points.flatMap(p=>p.amount==null?[]:[p.amount])
  const minimum=Math.min(...values),maximum=Math.max(...values)
  const first=points[0],last=points[points.length-1]
  const cursorIndex=points.findIndex(p=>p.at===cursor)
  const index=cursorIndex>=0?cursorIndex:points.length-1
  const current=points[index]
  const x=(at:number)=>last.at===first.at?width/2:5+(width-10)*(at-first.at)/(last.at-first.at)
  const y=(amount:number)=>5+92*(maximum===minimum?0.5:(maximum-amount)/(maximum-minimum))
  const pick=(at:number)=>setCursor(at)
  const read=(amount:number|null)=>amount==null?t('missing'):usd(amount)
  const arrow=(direction:-1|1)=>{
    const adjacent=points[index+direction]
    return <Pressable accessibilityRole="button" accessibilityLabel={t(direction<0?'previous':'next')}
      accessibilityState={{disabled:!adjacent}} disabled={!adjacent} onPress={()=>pick(adjacent.at)}
      style={{height:34,width:34,borderWidth:1,borderRadius:8,borderColor:c.border,justifyContent:'center',alignItems:'center',opacity:adjacent?1:0.4}}>
      <Icon name={direction<0?'ChevronLeft':'ChevronRight'} size={15} color={c.foreground}/>
    </Pressable>
  }
  return <View style={{gap:10,borderColor:c.border,borderTopWidth:1,paddingTop:12}}>
    <View style={{...ui.wrap,justifyContent:'space-between'}}>
      <Text style={heading}>{t('history')}</Text>
      <Text style={caption}>{t('hourly')}</Text>
    </View>
    <View style={ui.wrap}>{plans.map((id,i)=>
      <Button compact key={id} label={plan(id)} selected={i===column} onPress={()=>setColumn(i)}/>)}
    </View>
    {!values.length?<Text style={caption}>{t('emptyHistory')}</Text>:<>
      <View style={{...ui.wrap,justifyContent:'space-between'}}>
        <Text style={{...heading,...ui.num}}>{t('point',{time:stamp(current.at),amount:read(current.amount)})}</Text>
        <View style={ui.row}>
          {arrow(-1)}{arrow(1)}
          <Button compact label={t('last')} disabled={current===last} onPress={()=>setCursor(undefined)}/>
        </View>
      </View>
      <View style={{height:102}} onLayout={e=>setWidth(Math.round(e.nativeEvent.layout.width))}>
        {[0,0.5,1].map(n=><View key={n} style={{position:'absolute',left:0,right:0,top:5+92*n,height:1,backgroundColor:c.border}}/>)}
        {width>10?<View style={{position:'absolute',top:0,left:x(current.at),bottom:0,width:1,backgroundColor:c.foregroundMuted}}/>:null}
        {width>10?points.map((p,i)=>{
          const before=points[i-1],after=points[i+1]
          const center=x(p.at)
          const left=before?(x(before.at)+center)/2:0
          const right=after?(x(after.at)+center)/2:width
          const height=p.amount!=null?y(p.amount):0
          const dx=before?center-x(before.at):0
          const dy=before?.amount!=null?height-y(before.amount):0
          const length=Math.hypot(dx,dy)
          const radius=current===p?4:1.5
          // 缺样时保留空白，避免跨越断点画出并不存在的趋势。
          const line=p.amount!=null && before?.amount!=null && p.at-before.at<90*60_000
          return <View key={p.at} pointerEvents="box-none" style={{position:'absolute',top:0,bottom:0,left,width:Math.max(1,right-left)}}>
            {line?<View pointerEvents="none" style={{position:'absolute',height:2,width:length,backgroundColor:c.accent,
              top:height-dy/2-1,left:center-left-(dx+length)/2,transform:[{rotate:Math.atan2(dy,dx)+'rad'}]}}/>:null}
            {p.amount!=null?<View pointerEvents="none" style={{position:'absolute',height:radius*2,width:radius*2,borderRadius:radius,
              left:center-left-radius,top:height-radius,backgroundColor:current===p?c.foreground:c.accent}}/>:null}
            <Pressable accessibilityRole="button" accessibilityLabel={t('point',{time:stamp(p.at),amount:read(p.amount)})}
              accessibilityState={{selected:p===current}} onPress={()=>pick(p.at)} onHoverIn={()=>pick(p.at)} onFocus={()=>pick(p.at)} style={ui.grow}/>
          </View>
        }):null}
      </View>
      <View style={{...ui.row,justifyContent:'space-between'}}>
        <Text style={caption}>{stamp(first.at)}</Text>
        <Text style={caption}>{stamp(last.at)}</Text>
      </View>
      <View style={{...ui.wrap,columnGap:18}}>
        <Text style={label}>{t('minimum')} · {usd(minimum)}</Text>
        <Text style={label}>{t('maximum')} · {usd(maximum)}</Text>
      </View>
    </>}
  </View>
}

export function CommunityQuota({quotas,history,now}:{quotas:Quotas;history?:History;now:number}) {
  const {t,panel,heading,caption,stamp}=useCommunity()
  const [selected,setSelected]=useState(10080)
  const available=quotas.rows.filter(r=>acceptsWindow(r.plan,r.minutes))
  const hasFive=available.some(r=>r.minutes===300)
  const minutes=hasFive?selected:10080
  const priorities:string[]=[...plans,'plus','team']
  const rank=(plan:string)=>priorities.includes(plan)?priorities.indexOf(plan):priorities.length
  const rows=available.filter(r=>r.minutes===minutes).sort((a,b)=>rank(a.plan)-rank(b.plan)||a.plan.localeCompare(b.plan))
  return <View style={panel}>
    <View style={{...ui.wrap,justifyContent:'space-between'}}>
      <Text style={heading}>{t('title')}</Text>
      <View style={ui.wrap}>
        <Button compact label={t('weekly')} selected={minutes===10080} onPress={()=>setSelected(10080)}/>
        {hasFive?<Button compact label={t('five')} selected={minutes===300} onPress={()=>setSelected(300)}/>:null}
      </View>
    </View>
    <View style={{...ui.wrap,justifyContent:'space-between'}}>
      <Text style={caption}>{t('origin')}</Text>
      <Text style={caption}>{t('updated',{time:stamp(quotas.at)})}</Text>
    </View>
    {rows.length?<View style={{flexDirection:'row',flexWrap:'wrap',gap:10,alignItems:'flex-start'}}>
      {rows.map(row=><Quote key={row.plan+':'+minutes} row={row} now={now}/>)}
    </View>:<Text style={caption}>{t('empty')}</Text>}
    {minutes===10080 && history?.rows.length?<QuotaChart history={history}/>:null}
  </View>
}
