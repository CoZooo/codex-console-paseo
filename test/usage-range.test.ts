import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { localDate, selectedRange } from '../client/usageDates.ts'
import { readAudit, readStats } from '../server/stats/index.ts'
import { readTelemetry } from '../server/stats/telemetry.ts'
import { auditRpc, statsRpc } from '../shared/contracts.ts'
import { telemetryRpc } from '../shared/telemetry.ts'

const now = Date.parse('2026-07-14T08:00:00Z')
const day = 86_400_000
const digest = (id:string) => createHash('sha256').update(id).digest('hex')

async function fixture(calls:number[]) {
  const root = await mkdtemp(join(tmpdir(),'usage-range-'))
  await mkdir(join(root,'sessions'))
  const line = (time:number,type:string,payload:object) => JSON.stringify({timestamp:new Date(time).toISOString(),type,payload})
  const path = join(root,'sessions','rollout-2026-05-01T00-00-00-thread.jsonl')
  await writeFile(path,[
    line(calls[0],'session_meta',{id:'thread',model_provider:'magpie'}),
    ...calls.map((at,i)=>line(at,'token_usage_record',{
      thread_id:'thread',response_id:'r'+i,model:'pool/gpt-example',
      usage:{input_tokens:100,cached_input_tokens:75,output_tokens:10},
    })),
  ].join('\n'))
  await utimes(path,new Date(now),new Date(now))
  return [root]
}

test('custom range includes the full chosen minute, rejects invalid times and supports a one-minute query',()=>{
  const today=localDate(now)
  const oneMinute=selectedRange(today,today,'10:30','1030')
  assert.ok(typeof oneMinute!=='string')
  assert.equal(oneMinute.to-oneMinute.from,60_000)
  assert.equal(new Date(oneMinute.from).getHours(),10)
  assert.equal(selectedRange(today,today,'13:30','12:15'),'reversed')
  assert.equal(selectedRange(today,today,'24:00','23:59'),'invalidTime')
  assert.equal(selectedRange(today,today,'10:00','00:60'),'invalidTime')
  const full=selectedRange(today,today,'00:00','23:59')
  assert.ok(typeof full!=='string')
  assert.equal(full.to,localDate(today,1))
})

test('custom usage, chart, filtered session, audit pages and health agree at both boundaries across a remote midnight',async t=>{
  t.mock.timers.enable({apis:['Date'],now})
  const from = Date.parse('2026-05-06T15:59:00Z'), to = from + 120_000
  const range = {from,to,timeZone:'Asia/Singapore'}
  const roots = await fixture([from-1,from,from+30_000,to-1,to])
  const owners = new Map(['r0','r1','r2','r3','r4'].map(id=>[digest(id),id==='r2'?'b':'a']))
  const request = {threadId:'thread',model:'gpt-example',provider:'magpie',accountId:'a',range,offset:1}
  const filters = statsRpc.input.parse(request)
  const stats = await readStats(roots,filters.threadId,filters,{'gpt-example':{input:1,cached:1,output:1}},owners)
  assert.equal(stats.requests,2)
  assert.equal(stats.cost,0.00022)
  assert.equal(stats.sessions.length,1)
  assert.equal(stats.sessions[0].updatedAt,to-1)
  assert.deepEqual(stats.daily.map(d=>[d.day,d.tokens]),[['2026-05-06',110],['2026-05-07',110]])
  assert.deepEqual(stats.hourly?.map(d=>[d.at,d.end,d.tokens]),[[from,from+60_000,110],[from+60_000,to,110]])
  assert.equal(stats.models[0].requests,2)
  assert.equal(stats.byProvider?.[0].tokens,220)
  const audit = await readAudit(roots,auditRpc.input.parse(request),{},owners)
  const telemetry = await readTelemetry(roots,telemetryRpc.input.parse(request),new Map(),owners)
  assert.equal(audit.total,2)
  assert.deepEqual(audit.items.map(x=>x.at),[from])
  assert.deepEqual(telemetry.audit.map(x=>x.at),[from])
  assert.deepEqual(telemetry.recent.map(x=>x.at),[from,to-1])
})

test('custom month does not reintroduce focused sessions from outside the selected days',async t=>{
  t.mock.timers.enable({apis:['Date'],now})
  const roots = await fixture([now-60*day,now])
  const range = {from:Date.parse('2026-06-01T00:00:00Z'),to:Date.parse('2026-07-01T00:00:00Z'),timeZone:'UTC'}
  const stats = await readStats(roots,'thread',{range})
  assert.equal(stats.daily.length,30)
  assert.equal(stats.requests,0)
  assert.equal(stats.hourly,undefined)
  assert.equal(stats.sessions.length,0)
  await assert.rejects(readStats(roots,undefined,{range,weekly:true}),RangeError)
  await assert.rejects(readStats(roots,undefined,{range:{from:now-366*day,to:now-365*day}}),RangeError)
  assert.equal(statsRpc.input.safeParse({range:{...range,timeZone:'not-a-zone'}}).success,false)
  assert.equal(statsRpc.input.safeParse({range:{...range,from:range.to}}).success,false)
})

test('daylight saving changes preserve local day boundaries in a custom range',async t=>{
  t.mock.timers.enable({apis:['Date'],now})
  const from = Date.parse('2026-03-08T05:00:00Z'), to = Date.parse('2026-03-09T04:00:00Z')
  const range = {from,to,timeZone:'America/New_York'}
  const roots = await fixture([from-1,from,from+2*3_600_000,to-1,to])
  const stats = await readStats(roots,undefined,{range})
  assert.deepEqual(stats.daily.map(d=>[d.day,d.requests]),[['2026-03-08',3]])
  assert.equal(stats.hourly?.length,23)
  assert.equal(stats.hourly?.at(-1)?.end,to)
  assert.equal(stats.hourly?.reduce((n,d)=>n+d.tokens,0),330)
})
