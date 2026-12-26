import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { confirmSameRoute, corroborateHistory } from '../server/capacity/reconcile.ts'
import { localDay } from '../server/stats/rollout.ts'
import type { Point } from '../server/capacity/types.ts'

const digest=(s:string)=>createHash('sha256').update(s).digest('hex')
const now=Date.UTC(2026,7,4,12)
const at=now-2*86400000
const record={threadId:'thread',provider:'fixture-provider',at,model:'gpt-fixture',input:80,cached:40,output:10,
  weekly:{at,plan:'plus',resetAt:now-86400000,used:100}}
const p:Point={...record.weekly,id:'user-one',minutes:10080}
const old={...p,at:at-120000}
const actual=new Map([['response',record]])
test('historical quota confirmation requires two independent histories and an unambiguous workspace',()=>{
  const check=(points:Point[],archive:Point[])=>{
    const map=new Map<string,string>()
    corroborateHistory(actual,map,points,archive,now)
    return map.get(digest('response'))
  }
  assert.equal(check([p],[old]),'user-one')
  for (const bad of [{id:'another'},{resetAt:p.resetAt+12000},{plan:'different'}]) {
    assert.equal(check([p],[{...old,...bad}]),undefined)
    assert.equal(check([p,{...p,...bad,id:'another'}],[{...old,...bad}]),undefined)
  }
  assert.equal(check([p],[]),undefined)
  assert.equal(check([{...p,at:at-360000}],[old]),undefined)
  const rejected=new Map([[digest('response'),'']])
  corroborateHistory(actual,rejected,[p],[old],now)
  assert.equal(rejected.get(digest('response')),'')
})

test('same-day recovery only fills the interval between two independent readings of one provider, thread and plan',()=>{
  const days=new Map([[JSON.stringify([localDay(at),record.model]),p.id]])
  const known=new Map([[digest('one'),p.id],[digest('two'),p.id]])
  const middle={...record,at:at+1000,weekly:undefined}
  const calls:Parameters<typeof confirmSameRoute>[0]=new Map([
    ['one',record],['two',{...record,at:at+2000,weekly:{...record.weekly,at:at+2000}}],['third',middle],
    ['other-thread',{...middle,threadId:'other'}],['other-model',{...middle,model:'another'}],
    ['before',{...middle,at:at-1}],['after',{...middle,at:at+2001}],
    ['other-provider',{...middle,provider:'alternative'}],['no-provider',{...middle,provider:undefined}],
  ] as const)
  const conflict=new Map(known)
  conflict.set(digest('two'),'different-user')
  confirmSameRoute(calls,days,conflict)
  assert.equal(conflict.has(digest('third')),false)
  for (const bad of [{plan:'other'}, {resetAt:record.weekly.resetAt+6000}]) {
    const invalid=new Map(calls)
    invalid.set('third',{...middle,weekly:{...record.weekly,...bad}})
    const assignments=new Map(known)
    confirmSameRoute(invalid,days,assignments)
    assert.equal(assignments.has(digest('third')),false)
  }
  confirmSameRoute(calls,days,known)
  assert.equal(known.get(digest('third')),p.id)
  assert.equal(known.size,3)
})
