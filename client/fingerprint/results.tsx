import { Icon } from '@getpaseo/plugin/client/ui'
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { Job, Result, Sample, Summary } from '../../shared/fingerprint.ts'
import { Bar, Button, Notice, ui } from '../ui.tsx'
import { Copy, Disclosure, spread, useFingerprint } from './parts.tsx'
import type { Dispatch } from './model.ts'

function canRetry(s:Sample) {
  return s.state==='failed'||s.state==='cancelled'
}

function Candidates({result}:{result:Result}) {
  const {c,t,label,caption,pct,n}=useFingerprint()
  const [more,expand]=useState(false)
  const rows=result.ranking
  const top=rows[0]
  if(!top)return null
  const partial=top.probability===null
  return <View style={{gap:10}}>
    <View style={spread}>
      <Text style={{...label,fontWeight:'600'}}>{t('candidates')}</Text>
      <Text style={caption}>{t(partial?'score':'probability')}</Text>
    </View>
    {rows.slice(0,more?rows.length:4).map((item,i)=><View key={item.model} style={{...ui.row,alignItems:'flex-start'}}>
      <Text style={{...caption,minWidth:16}}>{n(i+1)}</Text>
      <View style={{...ui.grow,gap:5}}>
        <View style={ui.row}>
          <Text selectable style={{...label,...ui.grow,fontWeight:i===0?'600':'400'}}>{item.name||item.model}</Text>
          <Text numberOfLines={2} style={{...caption,maxWidth:'30%'}}>{item.family}</Text>
          <Text style={{...label,textAlign:'right',minWidth:50,fontWeight:i===0?'600':'400'}}>
            {item.probability===null?n(item.score,3):pct(item.probability)}
          </Text>
        </View>
        {item.probability!==null?<Bar value={item.probability*100} color={i===0?c.accent:c.foregroundMuted}/>:null}
      </View>
    </View>)}
    {rows.length>4?<Disclosure title={t(more?'less':'allCandidates',{n:n(rows.length)})} open={more} toggle={()=>expand(!more)}/>:null}
    {partial?<Text style={caption}>{t(result.samples.some(s=>s.state!=='ok')?'partial':'uncalibrated')}</Text>:null}
    {top.probability!=null&&top.probability<0.75?<Notice warning>{t('weak')}</Notice>:null}
  </View>
}

function SampleCard({sample,index,expected,retry,busy,manual}:{
  sample:Sample;index:number;expected:number;retry:()=>void;busy:boolean;manual:boolean
}) {
  const {c,t,label,caption,n}=useFingerprint()
  const [expanded,show]=useState(false)
  const {state,error,numbers}=sample
  const color=state==='ok'?c.statusSuccess:state==='failed'?c.statusWarning:state==='running'?c.accent:c.foregroundMuted
  const title=t('sample',{n:n(index+1)})
  const details=[sample.protocol && t(`protocol.${sample.protocol}`),
    sample.duration!=null?t('seconds',{n:n(sample.duration/1000,1)}):null,
    sample.attempts>1?t('attempts',{n:n(sample.attempts)}):null].filter(Boolean)
  return <View style={{borderWidth:1,borderRadius:9,padding:10,borderColor:c.border,backgroundColor:c.surface0,
    flexBasis:174,flexGrow:1,minWidth:0,gap:6}}>
    <View style={spread}>
      <Text style={{...label,fontWeight:'500'}}>{title}</Text>
      <Text style={{...caption,color}}>{t(`sampleState.${state}`)}</Text>
    </View>
    <View style={spread}>
      <Text style={{...label,fontWeight:'600',fontSize:label.fontSize+2}}>
        {n(sample.count)}<Text style={{...caption,fontWeight:'400'}}> / {n(expected)}</Text>
      </Text>
      {canRetry(sample)&&!manual?<Button compact icon="RefreshCw" label={t('retry')} disabled={busy}
        accessibilityLabel={t('retrySample',{n:n(index+1)})} onPress={retry}/>:null}
    </View>
    {state==='running'?<Bar value={sample.count*100/expected} color={c.accent}/>:null}
    {error&&error!=='cancelled'?<Text style={{...caption,color:c.statusWarning}}>{t(`failure.${error}`)}</Text>:null}
    {sample.responseModel?<Text selectable style={caption}>{t('reported',{model:sample.responseModel})}</Text>:null}
    {sample.routedProvider||sample.routedModel?<Text selectable style={caption}>
      {t('route',{route:[sample.routedProvider,sample.routedModel].filter(Boolean).join(' · ')})}
    </Text>:null}
    {details.length?<Text style={caption}>{details.join(' · ')}</Text>:null}
    {sample.input!=null && sample.output!=null?<Text style={caption}>{t('usage',{input:n(sample.input),output:n(sample.output)})}</Text>:null}
    {numbers?.length?<Disclosure title={t('numbers')} open={expanded} toggle={()=>show(!expanded)}/>:null}
    {expanded && numbers?.length?<Text selectable style={caption}>{numbers.join(', ')}</Text>:null}
  </View>
}

type Actions={busy:boolean;dispatch:Dispatch;edit:(job:Job)=>void}

function TargetRow({job,index,dispatch,busy,edit}:{job:Job;index:number}&Actions) {
  const {c,t,caption,label,line,n,pct}=useFingerprint()
  const [expanded,setExpanded]=useState(index===0)
  const r=job.targets[index]
  const top=r.ranking[0]
  const retry=r.samples.filter(canRetry).length
  const completed=r.samples.filter(s=>s.state==='ok').length
  const active=job.state==='running'&&r.samples.some(s=>s.state==='running'||s.state==='queued')
  const title=job.manual?job.label||t('manual'):r.model
  return <View style={line}>
    <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{expanded}}
      style={{...ui.row,minHeight:38}} onPress={()=>setExpanded(!expanded)}>
      <Icon name={active?'LoaderCircle':retry||r.error||r.modelLike===false?'CircleAlert':'CircleCheck'}
        color={active?c.accent:retry||r.error||r.modelLike===false?c.statusWarning:c.statusSuccess} size={16}/>
      <View style={{...ui.grow,gap:3}}>
        <Text style={{...label,fontWeight:'600'}}>{title}</Text>
        <Text style={caption}>{[!job.manual&&r.name,!job.manual&&t('effortUsed',{effort:t(`effort.${r.effort??job.effort}`)}),
          t('valid',{n:n(completed)})].filter(Boolean).join(' · ')}</Text>
      </View>
      {top?<View style={{maxWidth:'43%',gap:2,alignItems:'flex-end'}}>
        <Text style={{...label,fontWeight:'600',textAlign:'right'}}>{top.name||top.model}</Text>
        <Text style={caption}>{top.probability===null?t('partialLabel'):t('confidence',{value:pct(top.probability)})}</Text>
      </View>:null}
      <Icon name={expanded?'ChevronUp':'ChevronDown'} color={c.foregroundMuted} size={14}/>
    </Pressable>
    {expanded?<View style={{gap:12,paddingVertical:6}}>
      {r.error?<Notice warning>{t(`failure.${r.error}`)}</Notice>:null}
      {r.error==='scoring'&&!job.manual&&!retry?<Button compact icon="RefreshCw" label={t('rescore')}
        disabled={busy} onPress={()=>void dispatch({action:'retry',id:job.id,target:index})}/>:null}
      {r.modelLike===false?<Notice warning>{t('pattern')}</Notice>:null}
      <Candidates result={r}/>
      <View style={{...ui.wrap,alignItems:'flex-start',gap:8}}>
        {r.samples.map((sample,i)=><SampleCard key={i} index={i} sample={sample} expected={job.prompts[i].expected_count}
          manual={job.manual} busy={busy} retry={()=>void dispatch({action:'retry',id:job.id,target:index,sample:i})}/>)}
      </View>
      {job.manual?<Button compact label={t('edit')} icon="PenLine" disabled={busy} onPress={()=>edit(job)}/>:
        retry>1&&job.targets.length>1?<Button compact label={t('retryModel',{n:n(retry)})} icon="RefreshCw" disabled={busy}
          onPress={()=>void dispatch({action:'retry',id:job.id,target:index})}/>:null}
    </View>:null}
  </View>
}

export function RunState({job}:{job:Summary}) {
  const {c,t,caption}=useFingerprint()
  const state=job.state==='done'&&job.failed?'partial':job.state
  return <Text style={{...caption,fontWeight:'600',color:state==='done'?c.statusSuccess:state==='running'?c.accent:
    state==='failed'||state==='partial'?c.statusWarning:c.foregroundMuted}}>{t(`runState.${state}`)}</Text>
}

export function Results({job,busy,dispatch,edit,pending}:{job:Job;pending:boolean}&Actions) {
  const {c,t,stamp,panel,title,caption,n}=useFingerprint()
  const [showPrompts,setShowPrompts]=useState(false)
  const running=job.state==='running'
  const samples=job.targets.flatMap(r=>r.samples)
  const retryCount=samples.filter(canRetry).length
  const finished=retryCount+samples.filter(s=>s.state==='ok').length
  return <View style={panel}>
    <View style={spread}>
      <View style={ui.wrap}>
        <Text style={title}>{t(running?'progress':'results')}</Text>
        <RunState job={job}/>
      </View>
      <View style={ui.wrap}>
        {!running?<Copy text={()=>JSON.stringify(job,null,2)} label={t('copyResult')}/>:null}
        {running?<Button icon="Square" compact label={t('stop')} disabled={pending} onPress={()=>void dispatch({action:'cancel',id:job.id})}/>:
          !job.manual && retryCount>0?<Button primary compact label={t(samples.some(s=>s.state==='cancelled')?'retryIncomplete':'retryAll',{n:n(retryCount)})} icon="RefreshCw"
            disabled={busy} onPress={()=>void dispatch({action:'retry',id:job.id})}/>:null}
      </View>
    </View>
    <Bar value={finished*100/samples.length} color={c.accent}/>
    <View style={spread}>
      <Text style={caption} accessibilityLiveRegion="polite">
        {t('counts',{done:n(finished),total:n(samples.length),ok:n(job.ok)})}
      </Text>
      <Text style={caption}>{stamp(job.startedAt)}</Text>
    </View>
    {job.version||job.manual?<Text style={caption}>{[job.version && t('version',{version:job.version.slice(0,10)}),
      job.manual&&t('manual')].filter(Boolean).join(' · ')}</Text>:null}
    {job.error?<Notice warning>{t(`failure.${job.error}`)}</Notice>:null}
    {job.targets.some(r=>r.ranking.length)?<Text style={caption}>{t('interpret')}</Text>:null}
    <Disclosure title={t('prompts')} open={showPrompts} toggle={()=>setShowPrompts(!showPrompts)}/>
    {showPrompts?job.prompts.map((p,i)=><View key={p.id} style={{gap:5}}>
      <View style={spread}>
        <Text style={caption}>{t('question',{n:n(i+1),amount:n(p.expected_count)})}</Text>
        <Copy text={p.prompt} label={t('copyQuestion',{n:n(i+1)})}/>
      </View>
      <Text selectable style={caption}>{p.prompt}</Text>
    </View>):null}
    {job.targets.map((_,index)=><TargetRow key={index} job={job} index={index} dispatch={dispatch}
      busy={busy} edit={edit}/>)}
  </View>
}
