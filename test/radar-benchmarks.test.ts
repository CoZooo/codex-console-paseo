import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseBenchmarks, parseTrends } from '../server/radar/benchmarks.ts'

function block(name:string,content:unknown) {
  const attrs=name.startsWith('data-')?name:'id="'+name+'"'
  return '<script '+attrs+' type="application/json">'+JSON.stringify(content)+'</script>'
}
const tier={model:'sample-model',effort:'high'}
const other={...tier,effort:'low'}
const rows=[{...tier,score150:120,cost_usd:4,model_elapsed_seconds:950},{...other,score150:130,cost_usd:2}]
const overview={scores:{round_id:'round-five',rows},nailong:{published:true,parent:'round-four'}}
const chart={round_id:'round-four',protocol:'codex-four-weighted-150-v2',rows:[
  {...tier,id:'one',parts:{combined:100,pompeii:0.5,pelican:100,candy:0},score150:105,
    chart_metrics:{api_equivalent_usd_per_task:0.55,end_to_end_minutes_per_task:1.4}},
],full_cohort_frontiers:{time:['one']}}
const five={round_id:'round-five',weights:{combined:24,pompeii:18,pelican:9,candy:9,nailong:90},frontier_picks:[[tier.model,tier.effort]]}

test('matches tier and batch before showing task grades, separating per-task tradeoffs and overall totals',()=>{
  const result=parseBenchmarks(block('home-overview-data',overview)+block('codex-five-task-trend',five)+
    block('data-mtr-payload',chart)+block('data-two-task-payload',{rows:[{...other,candy:{cost_usd:1}}]})+
    block('data-pm-payload',{round_id:'old',rows:[{...tier,cost_usd:8}]})+
    block('data-nailong-payload',{rows:[{...tier,grades:{nailong:90},metrics:{cost_usd:2,elapsed_seconds:80}}]}))
  const [low,high]=result.rows
  assert.equal(low.effort,'low')
  assert.equal(low.four,undefined)
  assert.deepEqual(low.tests,[])
  assert.equal(high.cost,4)
  assert.equal(high.four?.cost,0.55)
  assert.equal(high.four?.minutes,1.4)
  assert.deepEqual(high.four?.frontier,['time'])
  assert.deepEqual(high.tests.map(t=>t.percent),[100,50,100,0,90])
  assert.equal(high.tests.find(t=>t.task==='pompeii')?.cost,undefined)
  assert.equal(high.tests.find(t=>t.task==='candy')?.cost,undefined)
  assert.equal(high.tests.find(t=>t.task==='nailong')?.seconds,80)
  assert.equal(high.pick,true)
  const mismatch=parseBenchmarks(block('home-overview-data',overview)+block('data-mtr-payload',{...chart,round_id:'old'}))
  assert.equal(mismatch.rows[1].four,undefined)
  const changed=parseBenchmarks(block('home-overview-data',overview)+block('data-mtr-payload',{...chart,protocol:'other'}))
  assert.equal(changed.rows[1].four,undefined)
})

test('ignores active scripts, refuses unsafe source URLs and consolidates featured and recent news',()=>{
  const article={source_url:'https://x.com/sample/status/42?utm_source=foo',published_at:'2025-11-05T11:10:22+08:00',
    title:{zh:'示例',en:'sample'},summary:{en:'brief'}}
  const data={...overview,news_featured:[article],news:[{items:[
    article,{...article,title:{zh:'样例'},source_url:'https://x.com.example.org/sample/status/42'},
    {...article,title:{zh:'注入'},source_url:'javascript:window.print()'},
    {...article,published_at:'invalid'},
  ]}]}
  const script=block('home-overview-data',data)
  assert.throws(()=>parseBenchmarks(script.replace('application/json','text/javascript')))
  const {news}=parseBenchmarks(script)
  assert.equal(news.length,3)
  assert.equal(news[0].featured,true)
  assert.equal(news[0].url,'https://x.com/sample/status/42')
  assert.equal(news[0].at,Date.parse('2025-11-05T03:10:22Z'))
  assert.equal(news[1].url,undefined)
  assert.equal(news[2].url,undefined)
})

test('history splits on changed rubric, missing grades and other protocols without mixing efforts',()=>{
  function batch(day:number,score:number|null,key='A',protocol=chart.protocol) {
    return {protocol,compatibility_key:key,completed_at:'2025-11-0'+day+'T00:00:00Z',score_max:150,
      points:[{...tier,score},{...other,score:42}]}
  }
  const {series}=parseTrends({batches:[batch(1,100),batch(2,0),batch(3,null),batch(4,99),
    batch(5,99,'B'),batch(6,118,'B','other'),batch(7,104,'B')]})
  assert.equal(series.length,2)
  assert.deepEqual(series[0].points.map(p=>p.slice(1)),[[100,0],[0,0],[99,1],[99,2],[104,3]])
  assert.deepEqual(series[1].points.map(p=>p[2]),[0,0,0,0,1,2])
  assert.throws(()=>parseTrends({batches:[batch(1,100,'A','other')]}))
})
