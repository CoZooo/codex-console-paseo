import assert from 'node:assert/strict'
import { test } from 'node:test'
import { quotaMeters } from '../client/pace.ts'
import { parseUsage } from '../server/quota.ts'
import { Directory, rank } from '../server/routing.ts'
import { enrich } from '../server/capacity/estimate.ts'
import { resetAdvice } from '../shared/resets.ts'
import type { Account, Credential } from '../shared/types.ts'

const now=Date.now()
const five={minutes:300,used:100,resetAt:now+60_000}
const week={minutes:10080,used:31,resetAt:now+3*86_400_000}
const login:Credential={kind:'chatgpt',ref:'demo',source:'codex-plus',accessToken:'synthetic',plan:'prolite'}

test('Pro and Business Premium expose the weekly allowance regardless of primary or secondary order',()=>{
  const primary_window={limit_window_seconds:18000,used_percent:100}
  const secondary_window={limit_window_seconds:604800,used_percent:31}
  const rate_limit={primary_window,secondary_window}
  for(const plan of ['prolite','pro','promax','Pro 500','Pro-Max','pro_lite','ChatGPT Pro 100','PRO200',
    'Pro (More)','Pro (Max)','self_serve_business_prolite','Business Premium','business_premium','premium']){
    for(const windows of [rate_limit,{primary_window:secondary_window,secondary_window:primary_window}]) {
      const reading=parseUsage({plan_type:plan,rate_limit:windows})
      assert.deepEqual(reading.windows,[{minutes:10080,used:31,resetAt:null}])
    }
    const account:Account={id:'a',label:'Example',kind:'chatgpt',sources:['codex'],status:'ready',plan,windows:[five,week]}
    assert.deepEqual(quotaMeters(account,now).map(m=>[m.minutes,m.value]),[[10080,69]])
    assert.deepEqual(quotaMeters({...account,windows:[]},now),[])
  }
  assert.deepEqual(parseUsage({rate_limit},'pro').windows.map(w=>w.minutes),[10080])
  for(const plan of ['plus','team','business_standard','Business Standard','enterprise','edu','project',undefined]){
    assert.deepEqual(parseUsage({rate_limit,plan_type:plan}).windows.map(w=>w.minutes),[300,10080])
  }
})

test('variable plans only show reported windows and cannot resurrect a superseded 5h reading',()=>{
  const a:Account={id:'a',kind:'chatgpt',label:'Example',status:'ready',sources:['codex'],windows:[]}
  const month={minutes:43200,resetAt:now+20*86_400_000,used:14}
  for(const plan of ['go','free','enterprise','edu','unknown',undefined]){
    const account={...a,plan,windows:[month],updatedAt:now}
    enrich([account],{requests:[],points:[{...five,id:a.id,at:now-5_000},{...week,id:a.id,at:now-5_000}]},{},now)
    assert.deepEqual(quotaMeters(account,now).map(m=>[m.minutes,m.value]),[[43200,86]])
    assert.equal(account.status,'ready')
    assert.equal(account.weekly,undefined)
  }
  assert.deepEqual(quotaMeters({...a,plan:'enterprise',windows:[week]},now).map(m=>m.minutes),[10080])
  assert.deepEqual(quotaMeters({...a,plan:'enterprise',windows:[five,week]},now).map(m=>m.minutes),[300,10080])
  assert.deepEqual(quotaMeters({...a,plan:'free',windows:[{...month,minutes:1440}]},now).map(m=>m.minutes),[1440])
  assert.deepEqual(quotaMeters({...a,plan:'go',windows:[five,month]},now).map(m=>m.minutes),[43200])
  assert.deepEqual(quotaMeters({...a,plan:'team',windows:[{...five,resetAt:now-1},week]},now).map(m=>m.minutes),[10080])
})

test('a cached 5h reading cannot exhaust a Pro account or replace its weekly reading; real cooldowns still apply',()=>{
  const directory=new Directory()
  const identity={id:'a',credentials:[login,{...login,source:'magpie' as const,windows:[week],quotaAt:now-10_000}]}
  directory.readings.set('a',{plan:'prolite',windows:[five],updatedAt:now})
  const a=directory.describe(identity)
  assert.deepEqual(a.windows,[week])
  assert.equal(a.status,'ready')
  assert.equal(a.updatedAt,now-10_000)
  const old={...a,windows:[five,week]}
  const other={...a,id:'b',plan:'plus',windows:[{...week,used:54}]}
  assert.equal(rank([other,old])[0].id,'a')
  assert.equal(rank([old,{...other,windows:[{...week,resetAt:now+3600000}]}],undefined,'reset')[0].id,'b')
  directory.limit('a',60)
  assert.equal(directory.describe(identity).status,'limited')
  directory.readings.set('a',{plan:'pro',windows:[{...week,used:100}],updatedAt:now})
  assert.equal(directory.describe(identity).status,'limited')
})

test('5h history does not change the weekly estimate, reading time, or reset reminders for Pro',()=>{
  const a:Account={id:'a',label:'Example',kind:'chatgpt',sources:['codex-plus'],status:'ready',plan:'promax',windows:[]}
  const plus:Account={...a,id:'b',plan:'plus'}
  const points=[a,plus].flatMap(({id})=>[{id,...week,at:now-120_000},{id,...five,at:now}])
  enrich([a,plus],{points,requests:[]},{},now)
  assert.deepEqual(a.windows,[week])
  assert.equal(a.updatedAt,now-120_000)
  assert.equal(a.status,'ready')
  assert.equal(a.weekly?.used,31)
  assert.equal(plus.status,'limited')
  assert.deepEqual(quotaMeters(plus,now).map(m=>m.value),[0,69])
  assert.equal(resetAdvice({...a,windows:[{...five,used:1}]},{target:now+5000,expires:now+5000,sources:[]},now),undefined)
})
