import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp,readFile,writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PluginServerContext } from '@getpaseo/plugin/server'
import { ResetTracker } from '../server/resets/index.ts'
import { alertsFor, currentHint } from '../server/resets/signals.ts'
import { Preferences } from '../server/preferences.ts'
import { resetAdvice, resetsRpc, type ResetEvent, type FeedKey } from '../shared/resets.ts'
import { quotaMeter } from '../client/pace.ts'
import type { Account } from '../shared/types.ts'

const now=Date.UTC(2026,4,15,14)
const hour=3_600_000
const plan:ResetEvent={id:'scheduled:123',at:now-2*hour,kind:'scheduled',sources:['codex-resets.com'],text:'Scheduled',target:now+hour/2}
const report:ResetEvent={id:'regular:456',kind:'regular',at:now-3*hour,sources:['codex-reset.com'],text:'Reported',confirmed:true}
const grant:ResetEvent={...report,id:'banked:222',kind:'banked'}
const account:Account={id:'a',kind:'chatgpt',label:'First',status:'ready',sources:['codex'],updatedAt:now-60_000,
  windows:[{minutes:300,used:50,resetAt:now+hour/4},{minutes:10080,used:80,resetAt:now+84*hour}]}
const prefs={resetAlerts:true,resetSince:now-5*hour,resetSent:[]}

test('automatic checks run every 15 minutes without alerts, sleep until the deadline and retry offline',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now})
  const interval=15*60_000
  const target=now+49*60_000
  const root=await mkdtemp(join(tmpdir(),'reset-poll-'))
  const settings=new Preferences(root)
  const send=t.mock.fn(async()=>({status:'sent'}))
  const server={handle(){},notifications:{send}} as unknown as PluginServerContext
  const accounts=t.mock.fn(async()=>[account])
  const proxy={host:'127.0.0.1',port:8888}
  let online=true
  const calls:FeedKey[]=[]
  const tracker=new ResetTracker(server,settings,accounts,async()=>online?proxy:null,async(key,via)=>{
    assert.deepEqual(via,proxy)
    calls.push(key)
    const announced=Date.now()>=now+interval && Date.now()<target
    if (key==='status') return {data:{stats:{total:4},scheduled_reset:announced?{
      id:'2',status:'scheduled',reset_type:'regular',text:'Scheduled',
      announced_at:new Date(Date.now()).toISOString(),scheduled_for:new Date(target).toISOString(),
    }:null}}
    if (key==='resets') return {data:[]}
    if (key==='timeline') return {events:[]}
    return {updated_at:new Date(Date.now()).toISOString(),reset_outlook:{probabilities:{rounded_24h:20}}}
  })
  const updates=t.mock.method(tracker,'update')
  const close=tracker.register()
  t.after(close)
  await updates.mock.calls[0].result
  assert.equal(await tracker.hint(),undefined)
  assert.deepEqual(calls.sort(),['forecast','resets','status','timeline'])
  t.mock.timers.tick(interval-1)
  assert.equal(updates.mock.callCount(),1)
  assert.equal(await tracker.hint(),undefined)
  t.mock.timers.tick(1)
  await updates.mock.calls[1].result
  assert.equal((await tracker.hint())?.target,target)
  assert.equal(calls.length,8)
  t.mock.timers.tick(target-Date.now()-1)
  assert.equal(updates.mock.callCount(),2)
  assert.equal(calls.length,8)
  online=false
  t.mock.timers.tick(1)
  await updates.mock.calls[2].result
  assert.equal(calls.length,8)
  assert.equal(await tracker.hint(),undefined)
  online=true
  t.mock.timers.tick(interval)
  await updates.mock.calls[3].result
  assert.equal(calls.length,12)
  assert.equal(send.mock.callCount(),0)
  assert.equal(accounts.mock.callCount(),0)
  assert.equal((await settings.read()).resetAlerts,false)
  close()
  t.mock.timers.tick(2*interval)
  assert.equal(updates.mock.callCount(),4)
})

test('reopening the page or restarting during a scheduled reset uses cache and only reminds locally',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now})
  const root=await mkdtemp(join(tmpdir(),'reset-scheduled-'))
  const target=now+97*60_000
  const sent:string[]=[]
  const server={handle(){},notifications:{send:async({key}:{key:string})=>{
    sent.push(key)
    return {status:'sent'}
  }}} as unknown as PluginServerContext
  const calls:FeedKey[]=[]
  const build=()=>new ResetTracker(server,new Preferences(root),async()=>[{...account,updatedAt:Date.now()}],
    async()=>({host:'127.0.0.1',port:8888}),async key=>{
      calls.push(key)
      if(key==='status') return {data:{stats:{total:4},scheduled_reset:{
        id:'7',status:'scheduled',reset_type:'regular',text:'Scheduled',
        announced_at:new Date(now-1).toISOString(),scheduled_for:new Date(target).toISOString(),
      }}}
      if(key==='timeline')return {events:[]}
      if(key==='resets')return {data:[]}
      if(key==='feed')return {tweets:[]}
      if(key==='service')return {current:{codex:'operational'},checked_at:new Date(now).toISOString(),incidents:[]}
      return {updated_at:new Date(now).toISOString(),reset_outlook:{probabilities:{rounded_24h:20}}}
    })
  const first=build()
  await first.update()
  assert.equal(calls.length,6)
  t.mock.timers.tick(20*60_000)
  await first.update({alerts:true})
  await first.update()
  assert.equal(calls.length,6)
  const tracker=build()
  const updates=t.mock.method(tracker,'update')
  t.after(tracker.register())
  await updates.mock.calls[0].result
  assert.deepEqual(sent,[])
  t.mock.timers.tick(target-Date.now()-hour)
  await updates.mock.calls[1].result
  assert.deepEqual(sent,['remaining-'+target])
  await tracker.update()
  assert.equal(calls.length,6)
  assert.equal(sent.length,1)
  await tracker.update({alerts:false})
  t.mock.timers.tick(hour-10_000)
  await tracker.update({refresh:true})
  assert.equal(calls.length,12)
  t.mock.timers.tick(10_000)
  await updates.mock.calls.at(-1)!.result
  assert.equal(calls.length,16)
  assert.equal((await tracker.hint())?.latest,undefined)
  t.mock.timers.tick(15*60_000)
  await updates.mock.calls.at(-1)!.result
  assert.equal(calls.length,20)
})

test('only an earlier scheduled global reset changes the pace marker, never the actual remaining quota or window',()=>{
  const hint=currentHint([plan,report],now,now+hour)
  const original=structuredClone(account)
  const weekly=quotaMeter(account,10080,now,hint)
  assert.equal(weekly.marker,0.5/84.5)
  assert.equal(weekly.value,20)
  assert.equal(weekly.delta,84*hour)
  assert.equal(weekly.ahead,0)
  assert.deepEqual(quotaMeter(account,300,now,hint),quotaMeter(account,300,now))
  assert.deepEqual(account,original)
  assert.equal(resetAdvice(account,hint,now),'remaining')
  assert.equal(resetAdvice({...account,updatedAt:report.at-1},hint,now),'refresh')
  assert.equal(resetAdvice({...account,kind:'api-key'},hint,now),undefined)
  for(const other of [
    currentHint([grant,{...plan,kind:'watch'}],now,now+hour),
    currentHint([{...report,at:now-1},plan],now,now+hour),
    currentHint([{...plan,target:now}],now,now+hour),
    currentHint([plan],now,now),
  ]) assert.deepEqual(quotaMeter(account,10080,now,other),quotaMeter(account,10080,now))
})

test('outstanding quota reminders exclude stale, blocked, spent, and earlier-reset accounts',()=>{
  const stale={...account,updatedAt:now-3*hour}
  const spent={...account,windows:[{minutes:10080,used:100,resetAt:now+5*hour}]}
  const earlier={...account,windows:account.windows.slice(0,1)}
  const current={...prefs,resetSince:now-1}
  const partial:Account[]=[stale,spent,earlier,{...account,status:'limited'},{...account,kind:'api-key'}]
  assert.deepEqual(alertsFor([plan],current,partial,now),[])
  const pending=alertsFor([plan],current,[account,...partial],now)
  assert.equal(pending.length,1)
  assert.equal(pending[0].title,'resetSoon')
  assert.equal(pending[0].value,'1')
  assert.deepEqual(alertsFor([plan],{...prefs,resetSent:[pending[0].key]},[account],now),[])
  assert.deepEqual(alertsFor([plan,report],{...prefs,resetAlerts:false},[account],now),[])
  const sent=alertsFor([report,grant],prefs,[],now)
  assert.equal(sent.length,2)
  assert.deepEqual(alertsFor([{...report,at:report.at+60_000,id:'regular:second'}],
    {...prefs,resetSent:sent.map(r=>r.key)},[],now),[])
  assert.deepEqual(alertsFor([report,grant],current,[],now),[])
})

test('proxy-only updates coalesce and retain history after failure without acting on stale plans',async t=>{
  t.mock.timers.enable({apis:['Date'],now})
  const root=await mkdtemp(join(tmpdir(),'resets-test-'))
  const settings=new Preferences(root)
  const sent:unknown[]=[]
  const server={notifications:{send:async(value:unknown)=>{sent.push(value);return {status:'sent'}}}} as unknown as PluginServerContext
  let online=false,failed=false
  const calls:FeedKey[]=[]
  const proxy={host:'127.0.0.1',port:8080}
  const load=async(key:FeedKey,via:typeof proxy)=>{
    assert.deepEqual(via,proxy)
    calls.push(key)
    if (failed && key==='status') throw Error('Unavailable')
    if (key==='status') return {data:{scheduled_reset:{id:'123',reset_type:'regular',status:'scheduled',text:'Upcoming',
      announced_at:new Date(now-100).toISOString(),scheduled_for:new Date(now+hour/2).toISOString()},stats:{total:1}}}
    if (key==='resets') return {data:[]}
    if (key==='timeline') return {events:[]}
    if (key==='feed') return {tweets:[]}
    if (key==='service') return {current:{codex:'operational'},checked_at:new Date(now).toISOString(),incidents:[]}
    return {updated_at:new Date(now).toISOString(),reset_outlook:{probabilities:{rounded_24h:10}}}
  }
  const tracker=(p:Preferences)=>new ResetTracker(server,p,async()=>[account],async()=>online?proxy:null,load)
  const first=tracker(settings)
  assert.equal((await first.update()).proxy,false)
  assert.equal(calls.length,0)
  online=true
  const [result]=await Promise.all([first.update(),first.update()])
  assert.equal(calls.length,6)
  assert.equal(resetsRpc.output.parse(result).hint?.target,plan.target)
  assert.equal(sent.length,0)
  await first.update({alerts:true})
  assert.equal(sent.length,1)
  assert.doesNotMatch(JSON.stringify(sent),/First|@|127\.0\.0\.1/)
  const restarted=tracker(new Preferences(root))
  await restarted.update()
  assert.equal(sent.length,1)
  t.mock.timers.tick(61_000)
  failed=true
  const snapshot=await restarted.update({refresh:true})
  assert.equal(snapshot.sources[0].status,'partial')
  assert.equal(snapshot.sources[1].status,'ok')
  assert.equal(snapshot.hint?.target,plan.target)
  assert.equal(sent.length,1)
  assert.ok(snapshot.events.some(e=>e.kind==='scheduled'))
  assert.equal((await first.update({alerts:false})).alerts,false)
  assert.equal((await settings.read()).rotation,false)
})

test('a schedule survives leaving the tracker, offline restart and the old 24h cutoff, then expires on time',async t=>{
  t.mock.timers.enable({apis:['Date'],now})
  const root=await mkdtemp(join(tmpdir(),'reset-history-'))
  const target=now+27*hour
  const scheduled={id:'42',reset_type:'regular',status:'scheduled',text:'Planned reset',
    announced_at:new Date(now-1000).toISOString(),scheduled_for:new Date(target).toISOString()}
  const proxy=async()=>({host:'127.0.0.1',port:8888})
  const server={} as PluginServerContext
  const feeds:Record<FeedKey,unknown>={
    status:{data:{scheduled_reset:scheduled,stats:{total:12}}},
    resets:{data:[]},timeline:{events:[]},feed:{tweets:[]},
    service:{current:{codex:'operational'},checked_at:new Date(now).toISOString(),incidents:[]},
    forecast:{updated_at:new Date(now).toISOString(),reset_outlook:{probabilities:{rounded_24h:33}}},
  }
  const tracker=new ResetTracker(server,new Preferences(root),async()=>[account],proxy,async key=>feeds[key])
  const first=await tracker.update()
  assert.equal(first.alerts,false)
  assert.equal(first.hint?.expires,target)
  t.mock.timers.tick(16*60_000)
  assert.equal((await tracker.hint())?.target,target)
  t.mock.timers.tick(25*hour)
  let requests=0
  const restored=new ResetTracker(server,new Preferences(root),async()=>[],async()=>null,async()=>{requests++;throw Error()})
  const hint=await restored.hint()
  assert.equal(hint?.target,target)
  assert.equal(resetAdvice(account,hint,Date.now()),'stale')
  assert.equal(quotaMeter(account,10080,Date.now(),hint).target,target)
  const offline=await restored.update()
  assert.equal(requests,0)
  assert.equal(offline.proxy,false)
  assert.equal(offline.checkedAt,first.checkedAt)
  const publicData=({events,forecast,service,summary}:typeof first)=>JSON.parse(JSON.stringify({events,forecast,service,summary}))
  assert.deepEqual(publicData(offline),publicData(first))
  assert.doesNotMatch(await readFile(join(root,'reset-tracker.json'),'utf8'),/First|8888|127\.0\.0\.1|accessToken/)
  t.mock.timers.tick(target-Date.now())
  assert.equal(await restored.hint(),undefined)
  assert.deepEqual(quotaMeter(account,10080,target,hint),quotaMeter(account,10080,target))
})

test('a corrected or withdrawn deadline supersedes the old source, even after restart',async t=>{
  t.mock.timers.enable({apis:['Date'],now})
  const root=await mkdtemp(join(tmpdir(),'reset-revisions-'))
  const at=new Date(now-hour).toISOString()
  let step=0
  const tracker=()=>new ResetTracker({} as PluginServerContext,new Preferences(root),async()=>[],
    async()=>({host:'127.0.0.1',port:8888}),async key=>{
      if (key==='status' && step===0) return {data:{stats:{total:10},scheduled_reset:{
        id:'7',status:'scheduled',text:'first',reset_type:'regular',announced_at:at,scheduled_for:new Date(now+hour).toISOString(),
      }}}
      if (key==='forecast' && step>0) return {
        updated_at:new Date(Date.now()).toISOString(),stale:step===1,
        latest_alert:{id:'7',state:step===3?'withdrawn':'active'},
        reset_outlook:{probabilities:{rounded_24h:30},display_signal:{
          tweet_id:'7',at,summary:'second',reset_type:'global',signal_type:'dated_commitment',
          window:{target_kind:'deadline',target_at:new Date(now+2*hour).toISOString()},
        }},
      }
      throw Error('offline')
    })
  const live=tracker()
  assert.equal((await live.update()).hint?.target,now+hour)
  for (step=1;step<=3;step++) {
    t.mock.timers.tick(60_000)
    const result=await live.update({refresh:true})
    const expected=step===3?undefined:now+step*hour
    assert.equal(result.hint?.target,expected)
    assert.equal(result.events.find(e=>e.kind==='scheduled')?.target,expected)
    assert.equal((await tracker().hint())?.target,expected)
  }
  assert.equal(currentHint([{...report,at:now-25*hour},{...plan,at:now-26*hour}],now),undefined)
  await writeFile(join(root,'reset-tracker.json'),'{invalid')
  assert.equal(await tracker().hint(),undefined)
})

test('multiple deadlines pause on the nearest, verify each on time and keep the later round after a restart',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now})
  const root=await mkdtemp(join(tmpdir(),'reset-multiple-'))
  const iso=(at:number)=>new Date(at).toISOString()
  const first=now+hour/2,second=now+hour,third=now+hour*1.5
  const planned=(id:string,target:number,at:number)=>({id,text:id,reset_type:'regular',status:'scheduled',
    announced_at:iso(at),scheduled_for:iso(target)})
  const calls:FeedKey[]=[]
  const tracker=()=>new ResetTracker({handle(){}} as unknown as PluginServerContext,new Preferences(root),async()=>[],
    async()=>({host:'127.0.0.1',port:8888}),async key=>{
      calls.push(key)
      const at=Date.now()
      if(key==='status') return {data:{stats:{total:4},scheduled_reset:at<third?planned('third',third,now-100):null}}
      if(key==='resets') return {data:[first,second].filter(x=>x>at).map(x=>planned(String(x),x,now-1000))}
      if(key==='timeline')return {events:[first,second,third].filter(x=>x<=at).map((x,i)=>({
        group:'reset',id:String(i),text:'Reset',observed_at:iso(x),confirmed:true,
      }))}
      return {updated_at:iso(at),reset_outlook:{probabilities:{rounded_24h:20}}}
    })
  const live=tracker()
  const updates=t.mock.method(live,'update')
  const close=live.register()
  t.after(close)
  const start=resetsRpc.output.parse(await updates.mock.calls[0].result)
  assert.deepEqual(start.upcoming?.map(e=>e.target),[first,second,third])
  assert.equal(start.hint?.target,first)
  assert.equal(calls.length,4)
  t.mock.timers.tick(first-now)
  const next=resetsRpc.output.parse(await updates.mock.calls[1].result)
  assert.equal(calls.length,8)
  assert.equal(next.hint?.latest,first)
  assert.equal(next.hint?.target,second)
  assert.deepEqual(next.upcoming?.map(e=>e.target),[second,third])
  close()
  const resumed=tracker()
  const checks=t.mock.method(resumed,'update')
  t.after(resumed.register())
  assert.equal(resetsRpc.output.parse(await checks.mock.calls[0].result).hint?.target,second)
  assert.equal(calls.length,8)
  t.mock.timers.tick(second-first)
  const last=resetsRpc.output.parse(await checks.mock.calls[1].result)
  assert.equal(calls.length,12)
  assert.equal(last.hint?.latest,second)
  assert.equal(last.hint?.target,third)
  assert.deepEqual(last.upcoming?.map(e=>e.target),[third])
  assert.equal((await tracker().hint())?.target,third)
  t.mock.timers.tick(third-second)
  const completed=resetsRpc.output.parse(await checks.mock.calls[2].result)
  assert.equal(calls.length,16)
  assert.deepEqual(completed.upcoming,[])
  assert.equal(completed.hint?.latest,third)
  assert.equal(completed.events.filter(e=>e.kind==='regular').length,3)
  const alerts=alertsFor(completed.events,prefs,[],third)
  assert.equal(alerts.length,3)
  assert.equal(alertsFor(completed.events,{...prefs,resetSent:[alerts[0].key]},[],third).length,2)
})

test('a new deadline or withdrawal from another site applies to the same announcement, not unrelated rounds',async t=>{
  t.mock.timers.enable({apis:['Date'],now})
  const root=await mkdtemp(join(tmpdir(),'reset-alias-'))
  const at=new Date(now-1000).toISOString()
  const url='https://x.com/example/status/101'
  let step=0
  const tracker=new ResetTracker({} as PluginServerContext,new Preferences(root),async()=>[],
    async()=>({host:'127.0.0.1',port:8888}),async key=>{
      if (key==='status' && step===0) return {data:{stats:{total:2},scheduled_reset:{
        id:'record-1',text:'First',status:'scheduled',reset_type:'regular',source:{url},
        announced_at:at,scheduled_for:new Date(now+hour).toISOString(),
      }}}
      if (key==='resets') return {data:[{id:'second',status:'scheduled',text:'Second',reset_type:'regular',
        announced_at:at,scheduled_for:new Date(now+3*hour).toISOString()}]}
      if (key==='forecast' && step>0) return {
        updated_at:new Date(Date.now()).toISOString(),latest_alert:{id:'101',state:step===2?'withdrawn':'active'},
        reset_outlook:{probabilities:{rounded_24h:20},display_signal:{
          tweet_id:'101',url,at,summary:'Correction',reset_type:'global',signal_type:'dated_commitment',
          window:{target_kind:'exact',target_at:new Date(now+2*hour-1).toISOString()},
        }},
      }
      throw Error('offline')
    })
  for (const deadlines of [[1,3],[2,3],[3]]) {
    const result=await tracker.update({refresh:true})
    assert.deepEqual(result.upcoming?.map(e=>e.target),deadlines.map(n=>now+n*hour))
    t.mock.timers.tick(60000)
    step++
  }
})
