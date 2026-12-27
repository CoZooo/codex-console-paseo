import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { deduplicate, enrich, weeklyEstimate } from '../server/capacity/estimate.ts'
import type { Point, Usage } from '../server/capacity/types.ts'
import type { Account } from '../shared/types.ts'

const minute = 60_000
const week = 10080 * minute
const start = Date.UTC(2025, 3, 1)
const owner = 'user-a:workspace-1'
const prices = { test: { input: 2, cached: 1, output: 5 } }

function point(min: number, used: number, origin = start): Point {
  return { id: owner, plan:'Plus', at:origin + min * minute, resetAt:origin + week, minutes:10080, used }
}

function requests(n: number, origin = start, from = 0): Usage[] {
  return Array.from({ length: n }, (_, i) => ({
    id:owner, at:origin + (from + i + 1) * minute, model:'test', requestId:[origin, from, i].join(':'),
    input:80_000, cached:40_000, output:20_000,
  }))
}

test('weekly evidence requires both consumption and request count; unknown prices still yield token limits', () => {
  for (const [delta, n, confidence] of [
    [0.99,25,'insufficient'],[1,2,'insufficient'],[1,3,'low'],[3,7,'low'],
    [3,8,'medium'],[9.99,25,'medium'],[10,24,'medium'],[10,25,'high'],
  ] as const) {
    const result = weeklyEstimate([point(0,0),point(30,delta)],requests(n),{})!
    assert.equal(result.confidence,confidence)
    assert.equal(result.sampleRequests,n)
    assert.equal(result.dollars,undefined)
    assert.equal(result.capacity,confidence === 'insufficient' ? undefined : Math.round(n*100_000*100/delta))
  }
})

test('holds and refunds telescope within activity; cache is included once and later calls are excluded', () => {
  const probes = [point(0,0), point(1,15), point(2,8), point(3,20), point(4,12), point(5,10)]
  probes[2].resetAt += 3000
  const rows = requests(3)
  rows.push({ ...rows[0], requestId:'after', at:start + 6*minute })
  const result = weeklyEstimate(probes.reverse(), rows, prices)!
  assert.equal(result.samplePercent,10)
  assert.equal(result.sampleTokens,300_000)
  assert.equal(result.observations,6)
  assert.equal(result.capacity,3_000_000)
  assert.equal(result.remaining,2_700_000)
  assert.ok(Math.abs(result.dollars! - 6.6) < 1e-8)
  assert.ok(Math.abs(result.dollarsLeft! - 5.94) < 1e-8)
  rows[1].model = 'not-priced'
  const partial = weeklyEstimate(probes, rows, prices)!
  assert.equal(partial.capacity,result.capacity)
  assert.equal(partial.dollars,undefined)
  assert.equal(partial.dollarsLeft,undefined)
})

test('separate local runs exclude idle gaps, including fractional drops split across checkpoints', () => {
  const probes = [point(0,0),point(3,1),point(30,1.7),point(60,2.5),point(63,3.5)]
  const rows = [...requests(3),...requests(3,start,60)]
  const result = weeklyEstimate(probes,rows,{})!
  assert.equal(result.sampleRequests,6)
  assert.equal(result.samplePercent,2)
  assert.equal(result.externalPercent,1.5)
  assert.equal(result.capacity,30_000_000)
})

test('a short jump between requests is excluded with its input boundary, while flat request intervals still count',()=>{
  const snapshots=[point(0,0),point(1,0),point(2,1),point(3,1),point(4,9),point(5,9),point(6,10)]
  const rows=[...requests(3),...requests(2,start,4)]
  const w=weeklyEstimate(snapshots,rows,prices)!
  assert.equal(w.samplePercent,2)
  assert.equal(w.externalPercent,8)
  assert.equal(w.sampleRequests,5)
  assert.equal(w.capacity,25000000)
})

test('overlapping requests can span a quota reading before either response completes',()=>{
  const rows=requests(3,start,2).map(r=>({...r,startedAt:start+10000}))
  const w=weeklyEstimate([point(0,0),point(1,3),point(4,3),point(5,4)],rows,prices)!
  assert.equal(w.samplePercent,4)
  assert.equal(w.externalPercent,0)
  assert.equal(w.sampleRequests,3)
})

test('an isolated high-consumption spike excludes the paired tokens and percentage only after enough comparable periods',()=>{
  const points=[point(0,0)]
  const rows:Usage[]=[]
  let used=0
  for(let i=1;i<=8;i++) {
    used+=i===4?12:2
    points.push(point(i*3,used))
    rows.push(...requests(3,start,(i-1)*3))
  }
  const w=weeklyEstimate(points,rows,prices)!
  assert.equal(w.samplePercent,14)
  assert.equal(w.externalPercent,12)
  assert.equal(w.sampleRequests,21)
  assert.equal(w.capacity,15000000)
  assert.equal(weeklyEstimate(points,rows,{test:{input:90,cached:1,output:30}})!.capacity,w.capacity)
  const distinct=rows.map((r,i)=>i>=9&&i<12?{...r,model:'different'}:r)
  assert.equal(weeklyEstimate(points,distinct,prices)?.sampleRequests,24)
})

test('a truncated log cannot turn a whole week of previously consumed quota into a tiny local estimate', () => {
  const rows = requests(3,start,9000)
  const result = weeklyEstimate([point(0,0),point(9003,81)],rows,prices)!
  assert.equal(result.capacity,undefined)
  assert.equal(result.confidence,'insufficient')
  assert.equal(result.externalPercent,81)
  const continued = weeklyEstimate([point(0,0),point(9003,81),point(9006,82)], [...rows,...requests(3,start,9003)], prices)!
  assert.equal(continued.sampleRequests,3)
  assert.equal(continued.capacity,30_000_000)
  assert.equal(continued.remaining,5_400_000)
  assert.equal(weeklyEstimate([point(9003,81)],rows,prices)?.capacity,undefined)
})

test('one response across sources counts once; ambiguous owners and other workspace data cannot contribute', () => {
  const rows = requests(4)
  const other = 'user-a:workspace-2'
  const sample = deduplicate([
    { requests:rows, points:[point(0,0),point(4,3)] },
    { requests:[rows[0],{...rows[1],id:other},{...rows[2],id:other,requestId:'other'}],
      points:[point(0,0),{...point(2,80),id:other}] },
  ])
  const result = weeklyEstimate(sample.points,sample.requests,prices)!
  assert.equal(result.observations,2)
  assert.equal(result.sampleRequests,3)
  assert.equal(result.samplePercent,3)
})

test('floating reset times before activation and 5-hour windows never supply weekly baselines', () => {
  const probes = [point(0,0,start-minute), point(1,0,start-2*minute), point(4,5), {...point(5,7),minutes:300,resetAt:start+300*minute}]
  const result = weeklyEstimate(probes,requests(4),prices)!
  assert.equal(result.observations,1)
  assert.equal(result.capacity,undefined)
})

test('only a recent, finished cycle with a matching owner, plan and sufficient evidence may back a new week', () => {
  const old = start - week
  const checkpoints = [point(0,0,old), point(25,10,old)]
  const active = [point(0,0),point(20,2)]
  const rows = [...requests(25,old),...requests(2)]
  const result = weeklyEstimate([...checkpoints,...active], rows,prices)!
  assert.equal(result.historical,true)
  assert.equal(result.confidence,'medium')
  assert.equal(result.sampleRequests,25)
  assert.equal(result.resetAt,start+week)
  assert.equal(result.used,2)
  assert.equal(result.capacity,25_000_000)
  assert.equal(result.remaining,24_500_000)
  for (const patch of [{id:'user-a:workspace-2'},{plan:'pro'},{plan:undefined}]) {
    assert.equal(weeklyEstimate([...checkpoints.map(p=>({...p,...patch})),...active],rows,prices)?.capacity,undefined)
  }
  assert.equal(weeklyEstimate([...checkpoints,...active].map(p=>({...p,plan:undefined})),rows,prices)?.capacity,undefined)
  assert.equal(weeklyEstimate([...checkpoints,...active],requests(7,old),prices)?.capacity,undefined)
  const ancient = start - 4*week
  assert.equal(weeklyEstimate([point(0,0,ancient),point(25,10,ancient),...active],requests(25,ancient),prices)?.capacity,undefined)
  const local = weeklyEstimate([...checkpoints,...active],[...rows,...requests(1,start,4)],{})!
  assert.equal(local.historical,false)
  assert.equal(local.confidence,'low')
})

test('dashboard can borrow previous evidence but never its usage, expired reset or latest check time', () => {
  const old = start-week
  const account: Account = {
    id:owner, plan:'plus', label:'Test', kind:'chatgpt', sources:['codex'], status:'ready',
    windows:[{minutes:10080,used:0,resetAt:start+week}],updatedAt:start+minute,
  }
  enrich([account], {
    requests:requests(8,old), points:[point(0,0,old),point(10,4,old),{...point(1,99),at:start+10*minute}],
  },{},start+2*minute)
  assert.equal(account.weekly?.historical,true)
  assert.equal(account.weekly?.remaining,20_000_000)
  assert.equal(account.weekly?.updatedAt,start+minute)
  assert.deepEqual(account.windows,[{minutes:10080,used:0,resetAt:start+week}])
})

test('dashboard replays each weekly estimate with only the calls completed by then, isolated by account and reset', () => {
  const make = (id:string):Account => ({id,plan:'plus',label:'Test',kind:'chatgpt',sources:['codex'],status:'ready',windows:[]})
  const other = 'user-b'
  const points = [point(0,0),point(3,2),point(6,3),point(9,5)]
  const rows = requests(9).map((r,i)=>({...r,model:'custom-route/test',input:i<3?r.input:r.input+50000}))
  const data = deduplicate([
    {points:[...points,point(0,0,start-week),point(20,5,start-week)],requests:[...rows,...requests(20,start-week)]},
    {points:points.map(p=>({...p,id:other})),requests:rows.map(r=>({...r,id:other,requestId:'b'+r.requestId,input:40000}))},
  ])
  const a=make(owner), b=make(other)
  const cache = new Map()
  enrich([a,b],data,prices,start+6*minute,{},cache)
  const series = a.weekly!.trend!
  assert.deepEqual(series.map(r=>[r.at,r.capacity,r.remaining]),[
    [start+3*minute,15000000,14700000],[start+6*minute,25000000,24250000],
  ])
  assert.equal(series[0].dollars?.toFixed(2),'33.00')
  assert.equal(series.at(-1)?.dollarsLeft,a.weekly?.dollarsLeft)
  assert.equal(b.weekly!.trend![0].capacity,9000000)
  const changed = {test:{input:4,cached:2,output:10}}
  const repriced = make(owner)
  enrich([repriced],data,changed,start+6*minute,{},cache)
  assert.equal(repriced.weekly?.trend?.[0].dollars?.toFixed(2),'66.00')
  assert.equal(repriced.weekly?.trend?.[0].capacity,series[0].capacity)
  const updated = make(owner)
  enrich([updated],data,changed,start+9*minute,{},cache)
  assert.deepEqual(updated.weekly?.trend?.map(r=>r.capacity),[15000000,25000000,24000000])
  assert.equal(updated.weekly?.trend?.[0].dollars?.toFixed(2),'66.00')
  const unpriced = make(owner)
  enrich([unpriced],data,{},start+9*minute,{},cache)
  assert.equal(unpriced.weekly!.trend![0].dollars,undefined)
  const gateway = make(owner)
  enrich([gateway],data,prices,start+9*minute)
  assert.equal(gateway.weekly?.trend,undefined)
})

test('trend honors plan changes, a closed calibration and the last actual observation even in dense logs',()=>{
  const make = ():Account => ({id:owner,plan:'plus',label:'Test',kind:'chatgpt',sources:['codex'],status:'ready',windows:[]})
  const points = Array.from({length:81},(_,i)=>({...point(i,i),plan:i<6?'pro':'plus'}))
  const data = {points,requests:requests(80)}
  const now = start+81*minute
  const a = make()
  enrich([a],data,prices,now,{},new Map())
  const trend = a.weekly!.trend!
  assert.ok(trend.length>=2 && trend.length<=24)
  assert.ok(trend.every(r=>r.at>=start+9*minute && points.some(p=>p.at===r.at)))
  assert.equal(trend.at(-1)?.at,points.at(-1)?.at)
  assert.equal(trend.at(-1)?.remaining,a.weekly?.remaining)
  const b = make()
  const sample = {resetAt:start+week,start:start+70*minute,end:start+75*minute}
  enrich([b],data,prices,now,{[owner]:sample},new Map())
  assert.ok(b.weekly!.trend!.every(r=>r.at>=start+73*minute && r.capacity===10000000))
  assert.equal(b.weekly!.trend!.at(-1)?.remaining,2000000)
  assert.equal(b.weekly!.sampleRequests,5)
})

const probe = (min:number,used:number,plan:string,origin=start) => ({...point(min,used,origin),plan})
const account = (plan:string):Account => ({
  id:owner,plan,label:'Test',kind:'chatgpt',sources:['codex-plus'],status:'ready',windows:[],
})

test('an upgrade and downgrade in one window keep separate samples, trends and calibrations',()=>{
  const points = [
    probe(0,0,'Prolite'),probe(8,8,'pro_lite'),probe(9,4,'Pro'),probe(12,5,'pro'),probe(15,6,'PRO'),
    probe(16,12,'prolite'),probe(19,15,'ChatGPT Pro Lite'),probe(22,18,'prolite'),
  ]
  const data = {points,requests:requests(22)}
  const calibration = {resetAt:start+week,start,end:start+8*minute,plan:'prolite'}
  const cache = new Map()
  const upgraded = account('pro')
  enrich([upgraded],data,prices,start+15*minute,{[owner]:calibration},cache)
  assert.equal(upgraded.weekly?.calibration,undefined)
  assert.equal(upgraded.weekly?.capacity,30_000_000)
  assert.deepEqual(upgraded.weekly?.trend?.map(p=>p.capacity),[30_000_000,30_000_000])
  const back = account('Prolite')
  enrich([back],data,prices,start+16*minute,{[owner]:calibration},cache)
  assert.equal(back.weekly?.historical,true)
  assert.equal(back.weekly?.capacity,10_000_000)
  assert.equal(back.weekly?.used,12)
  assert.equal(back.weekly?.calibration,undefined)
  const active = account('prolite')
  enrich([active],data,prices,start+22*minute,{[owner]:{...calibration,plan:undefined}},cache)
  assert.equal(active.weekly?.calibration,undefined)
  assert.equal(active.weekly?.sampleRequests,6)
  assert.equal(active.weekly?.dollars?.toFixed(2),'22.00')
  assert.deepEqual(active.weekly?.trend?.map(p=>p.at),[start+19*minute,start+22*minute])
  assert.equal(data.requests.length,22)
})

test('mixed past weeks use only the selected plan, including the dollar to token conversion',()=>{
  const old = start-week
  const points = [
    probe(0,0,'Pro',old),probe(8,4,'Pro',old),probe(9,8,'Prolite',old),probe(17,16,'Prolite',old),
    probe(0,0,'Pro'),probe(10,5,'Pro'),probe(11,10,'Prolite'),probe(12,11,'Prolite'),
  ]
  const rows = [...requests(17,old), ...requests(10).map(r=>({...r,model:'expensive'})),...requests(1,start,11)]
  const result = weeklyEstimate(points,rows,{...prices,expensive:{input:50,cached:50,output:80}})!
  assert.equal(result.historical,true)
  assert.equal(result.capacity,10_000_000)
  assert.equal(result.remaining,8_900_000)
  assert.equal(result.sampleRequests,8)
  assert.equal(result.dollars?.toFixed(2),'22.00')
  assert.equal(weeklyEstimate(points.map(p=>p.at<start?{...p,plan:'self_serve_business_prolite'}:p),rows,prices)?.capacity,undefined)
})

test('a conflicting request cuts the interval even if the next observation has already switched back',()=>{
  const points=[probe(0,0,'Prolite'),probe(4,2,'Prolite'),probe(8,4,'Prolite'),probe(11,7,'Prolite')]
  const rows=requests(11).map((r,i)=>({...r,plan:i===5?'pro':'prolite'}))
  const result=weeklyEstimate(points,rows,prices)!
  assert.equal(result.sampleRequests,3)
  assert.equal(result.capacity,10_000_000)
  assert.equal(result.sampleStart,start+8*minute)
  assert.equal(result.samplePercent,3)
  const current=account('pro')
  enrich([current],{points,requests:rows},prices,start+12*minute)
  assert.equal(current.weekly,undefined)
})

test('switching plans on a different reset still separates the two matching readings',()=>{
  const points=[probe(0,0,'Prolite'),probe(4,2,'Prolite'),probe(6,1,'Pro',start+minute),
    probe(8,4,'Prolite'),probe(11,7,'Prolite')]
  const result=weeklyEstimate(points,requests(11),prices)!
  assert.equal(result.sampleRequests,3)
  assert.equal(result.sampleStart,start+8*minute)
  assert.equal(result.capacity,10_000_000)
  const stale=account('prolite')
  enrich([stale],{points:points.slice(0,3),requests:requests(6)},prices,start+7*minute)
  assert.equal(stale.weekly,undefined)
})

test('unlabelled observations and imported calls cannot bridge a plan switch or replace earlier evidence',()=>{
  const original = probe(0,0,'Prolite')
  const data=deduplicate([
    {points:[original],requests:[]},
    {points:[{...original,plan:'Pro'}, {...point(4,10),plan:undefined},probe(8,12,'pro'),probe(11,13,'Pro')],
      requests:requests(11)},
  ])
  assert.equal(data.points[0].plan,'Prolite')
  data.requests.push({...requests(1,start,10)[0],requestId:'device',plan:'prolite',imported:true})
  const result=weeklyEstimate(data.points,data.requests,prices)!
  assert.equal(result.sampleRequests,3)
  assert.equal(result.importedRequests,0)
  assert.equal(result.samplePercent,1)
  assert.equal(result.capacity,30_000_000)
})
