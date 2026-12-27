import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtemp,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import type {PluginServerContext} from '@getpaseo/plugin/server'
import {Preferences} from '../server/preferences.ts'
import {registerRadar} from '../server/radar/index.ts'
import {parseRadar} from '../server/radar/feeds.ts'
import {radarRpc} from '../shared/radar.ts'

test('old installs stay private, concurrent viewers share one request, disabling aborts in-flight work',async t=>{
  const root=await mkdtemp(join(tmpdir(),'model-radar-'))
  await writeFile(join(root,'settings.json'),JSON.stringify({defaultId:null,enabled:false,appearance:{theme:'graphite'}}))
  const prefs=new Preferences(root)
  let invoke!:(input:unknown)=>Promise<unknown>
  const server={handle(_rpc:unknown,fn:typeof invoke){invoke=fn}} as unknown as PluginServerContext
  let calls=0,checks=0,active=false,aborted=false
  let notify!:()=>void
  const started=new Promise<void>(resolve=>{notify=resolve})
  const resolve=async()=>{checks++;return active?{host:'127.0.0.1',port:1234}:null}
  const close=registerRadar(server,prefs,resolve,async(_key,route,signal)=>{
    assert.equal(route.port,1234)
    calls++
    notify()
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>{aborted=true;reject(signal.reason)}))
  })
  t.after(close)
  const read=async()=>radarRpc.output.parse(await invoke({section:'speed',refresh:true})).status
  const set=async (enabled:boolean)=>prefs.update(s=>({appearance:{...s.appearance,showRadar:enabled}}))
  assert.equal((await prefs.read()).appearance.showRadar,false)
  assert.equal(await read(),'disabled')
  assert.equal(checks,0)
  await set(true)
  assert.equal(await read(),'proxy')
  assert.equal(calls,0)
  active=true
  const jobs=Promise.all([read(),read()])
  await started
  await set(false)
  assert.deepEqual(await jobs,['disabled','disabled'])
  assert.equal(aborted,true)
  assert.equal(await read(),'disabled')
  assert.equal(calls,1)
  assert.equal((await prefs.read()).appearance.theme,'graphite')
})

test('community prices only include matching OpenAI windows and latest reports, with no personal fallbacks',()=>{
  const at='2026-04-01T02:00:00Z'
  const row={plan:'plus',vendor:'openai',sampleBasis:'account_window',tier:null,updatedAt:at,sampleCount:5,
    freshForSeconds:600,window:{kind:'sevenDay',minutes:10080,name:null},dataStatus:'available',mix:[],
    capMicroUsd:54_000_000,lowMicroUsd:24_000_000,highMicroUsd:85_000_000}
  const data=parseRadar('quotas',{contract:'deng-quota-estimates/1',enabled:true,asOf:at,minimumDevices:3,groups:[
    {...row,plan:'team',sampleCount:1},{...row,vendor:'other'},{...row,window:{...row.window,name:'trial'}},
    {...row,updatedAt:'2026-04-01T01:00:00Z',capMicroUsd:33_000_000},row,
    ...['plus','team','prolite','pro','promax','self_serve_business_prolite'].map(plan=>({...row,plan,window:{kind:'fiveHour',minutes:300,name:null}})),
    {...row,plan:'promax'},
  ]})
  assert.deepEqual(data.quotas?.rows.map(r=>[r.plan,r.minutes,r.median]),[
    ['team',10080,null],['plus',10080,54],['plus',300,54],['team',300,54],['promax',10080,54],
  ])
  assert.throws(()=>parseRadar('history',{method:'median',rows:[]}))
  assert.throws(()=>parseRadar('daily',{ok:true,window_hours:168,since:at,until:at,models:[]}))
})

test('model adoption keeps the full effort denominator and rejects incomplete or demo data',()=>{
  const from='2026-04-01T00:00:00Z',to='2026-04-01T02:00:00Z'
  const source={ok:true,demo:false,sections:{practical2h:{from,to,complete:true,ok:true,demo:false,
    window:'2h',source:'codex',totals:{requests:10},models:[{model:'test-model',requests:10,
      efforts:[{effort:'high',requests:8,outputTokS:35},{effort:'unknown',requests:2,outputTokS:null}]}]}}}
  assert.equal(parseRadar('usage',source).usage?.rows[0].efforts[1].speed,null)
  assert.throws(()=>parseRadar('usage',{...source,demo:true}))
  source.sections.practical2h.models[0].efforts.pop()
  assert.throws(()=>parseRadar('usage',source))
})

test('sustained score drops are separate from the published benchmark scores',()=>{
  const model={model:'model-a',effort:'high',current_iq:95,drop_12h:2,average_iq_24h:103,average_iq_48h:100}
  const result=parseRadar('alerts',{data:{degradation_alerts:[model,{...model,drop_12h:-2},{...model,current_iq:102}]}})
  assert.deepEqual(result.alerts?.rows,[{model:'model-a',effort:'high',score:95,drop24:8,drop48:5}])
  assert.throws(()=>parseRadar('alerts',{error:'offline'}))
})
