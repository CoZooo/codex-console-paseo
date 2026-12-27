import { useState } from 'react'
import { Text, View } from 'react-native'
import { type Challenge, type Job } from '../../shared/fingerprint.ts'
import { Button, Notice, ui } from '../ui.tsx'
import { sampleCount, type Dispatch } from './model.ts'
import { Copy, Disclosure, Field, spread, useFingerprint } from './parts.tsx'

function Answer({prompt,index,reply,change,sample}:{
  prompt:Challenge;index:number;reply:string;change:(s:string)=>void;sample:ReturnType<typeof sampleCount>
}) {
  const {t,c,n,caption,panel}=useFingerprint()
  const [open,toggle]=useState(false)
  const {min,count}=sample
  const title=t('question',{n:n(index+1),amount:n(prompt.expected_count)})
  return <View style={{...panel,gap:7,flexGrow:1,flexBasis:265,minWidth:0}}>
    <View style={spread}>
      <Disclosure title={title} open={open} toggle={()=>toggle(!open)}/>
      <Copy text={prompt.prompt} label={t('copyQuestion',{n:n(index+1)})}/>
    </View>
    {open?<Text selectable style={caption}>{prompt.prompt}</Text>:null}
    <Field value={reply} change={change} placeholder={t('paste',{n:n(index+1)})} limit={32768} multiline/>
    <Text style={{...caption,color:!reply?c.foregroundMuted:count>=min?c.statusSuccess:c.statusWarning}}>
      {t('validNumbers',{n:n(count),min:n(min)})}
    </Text>
  </View>
}

export function Manual({initial,dispatch,busy,launching,generating}:{
  initial?:Job;dispatch:Dispatch;busy:boolean;launching:boolean;generating:boolean
}) {
  const {t,title,caption}=useFingerprint()
  const [prompts,setPrompts]=useState<Challenge[]>(initial?.prompts??[])
  const [replies,setReplies]=useState(()=>initial?.targets[0].samples.map(s=>s.numbers?.join(', ')??'')??['','',''])
  const [label,setLabel]=useState(initial?.label??'')
  const [confirm,setConfirm]=useState(false)
  const generate=async()=>{
    if(!confirm && replies.some(s=>s.trim()))return setConfirm(true)
    const result=await dispatch({action:'newPrompts'})
    if(!result?.prompts)return
    setPrompts(result.prompts)
    setReplies(['','',''])
    setConfirm(false)
  }
  const samples=prompts.map((p,i)=>sampleCount(replies[i],p.expected_count))
  const valid=samples.filter(s=>s.valid).length
  return <View style={{gap:10}}>
    <View style={spread}>
      <Text style={title}>{t('manualTesting')}</Text>
      <View style={ui.wrap}>
        {confirm?<Button label={t('back')} onPress={()=>setConfirm(false)}/>:null}
        <Button icon="Shuffle" label={t(confirm?'replace':prompts.length?'shuffle':'generate')} busy={generating}
          primary={!prompts.length} disabled={launching} onPress={()=>void generate()}/>
      </View>
    </View>
    <Text style={caption}>{t('manualHint')}</Text>
    {confirm?<Notice warning>{t('discard')}</Notice>:null}
    {prompts.length?<>
      <View style={{...ui.wrap,gap:10,alignItems:'stretch'}}>
        {prompts.map((p,i)=><Answer key={p.id} index={i} prompt={p} reply={replies[i]} sample={samples[i]}
          change={s=>setReplies(old=>old.map((v,j)=>i===j?s:v))}/>)}
      </View>
      <View style={spread}>
        <View style={{flexGrow:1,flexBasis:180,minWidth:0}}>
          <Field placeholder={t('runName')} value={label} change={setLabel} limit={120}/>
        </View>
        <Button primary label={t('analyze')} icon="Fingerprint" busy={launching} disabled={busy||!valid||confirm}
          onPress={()=>void dispatch({action:'manual',prompts,replies,label:label.trim()||undefined})}/>
      </View>
      {valid<3?<Text style={caption}>{t('manualPartial')}</Text>:null}
    </>:null}
  </View>
}
