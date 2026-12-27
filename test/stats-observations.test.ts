import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readAudit, readResponseIndex, readStats } from '../server/stats/index.ts'
import { inferByWindow, responseObservations } from '../server/stats/observations.ts'
import type { Evidence, Point, Usage } from '../server/capacity/types.ts'
import type { Identity } from '../shared/types.ts'

const now = Date.now()
const day = 86400000
const owner = 'one'
const body = {input_tokens:200, cached_input_tokens:160, output_tokens:8, reasoning_output_tokens:4}
const at = now-30000
const resetAt = Math.ceil((now+day)/1000)*1000
const digest = (response:string)=>createHash('sha256').update(response).digest('hex')
const point = (time:number,used:number):Point=>({id:owner, minutes:10080, at:time, resetAt, used, plan:'plus'})
const identities:Identity[] = [{id:owner,credentials:[{
  source:'codex-plus', userId:'fictional', workspaceId:'example',kind:'chatgpt',plan:'plus',ref:'fixture',
}]}]
const sample = {input:200,cached:160,output:8,at,threadId:'thread',model:'fixture'}
const anchors = [point(at-2000,5),point(at+2000,7)]
const actual = new Map([['response',{...sample, weekly:{at:at+100,used:6,resetAt,plan:'plus'}}]])
const request:Usage = {...sample,id:owner,requestId:digest('response')}

test('only same-turn usage with matching counts attaches passive readings; the index is not an RPC payload',async()=>{
  const root=await mkdtemp(join(tmpdir(),'console-probes-'))
  await mkdir(join(root,'sessions'))
  const start=now-8*day
  const reset=Math.ceil((start+day)/1000)*1000
  const row=(type:string,payload:object,offset=0)=>JSON.stringify({type,timestamp:new Date(start+offset).toISOString(),payload})
  const event=(type:string,turn_id='turn')=>row('event_msg',{type,turn_id})
  const response=(response_id:string)=>row('token_usage_record',{response_id,thread_id:'thread',turn_id:'turn',model:'model',usage:body})
  const snapshot=(changes:object={},offset=100,overrides:object={})=>row('event_msg',{
    type:'token_count',info:{last_token_usage:{...body,...changes}},
    rate_limits:{limit_id:'codex',plan_type:'plus',secondary:{used_percent:6,window_minutes:10080,resets_at:reset/1000},...overrides},
  },offset)
  await writeFile(join(root,'sessions','rollout-2026-01-01T00-00-00-thread.jsonl'),[
    event('task_started'), response('matched'), snapshot(),
    response('stale'),snapshot({input_tokens:205}),snapshot(),
    response('mismatched-cache'),snapshot({cached_input_tokens:140}),
    response('invalid-limit'),snapshot({},100,{limit_id:'different-feature'}),
    response('delayed'),snapshot({},11000),
    response('wrong-turn'),event('task_complete'),event('task_started','next'),snapshot(),
    response('other'),snapshot(),
  ].join('\n'))
  assert.equal((await readResponseIndex([root])).size,0)
  const data=await readResponseIndex([root],28)
  assert.equal(data.size,7)
  assert.deepEqual(data.get('matched')?.weekly,{at:start+100,used:6,resetAt:reset,plan:'plus'})
  for (const [id,value] of data) if (id!=='matched') assert.equal(value?.weekly,undefined,id)
  const rpc = [await readAudit([root],{threadId:'thread'}),await readStats([root])]
  assert.doesNotMatch(JSON.stringify(rpc),/wrong-turn|matched|resetAt|responseId/)
})

test('only unique workspace-qualified identities with two bracketing independent readings qualify',()=>{
  const infer=(points:Point[],owners=identities)=>inferByWindow({points,requests:[]},actual,now,owners)
  assert.equal(infer(anchors).get(request.requestId),owner)
  for(const points of [
    [],[anchors[0]], [point(at-2000,6),point(at+2000,6)],
    [point(at-2000,7),point(at+2000,8)], [point(at-3600000,5),point(at+2000,7)],
    [point(at-2000,5),{...anchors[1],plan:'other'}],
    [point(at-2000,5),{...anchors[1],minutes:300}],
    [point(at-2000,5),{...anchors[1],resetAt:resetAt+10000}],
    [...anchors,point(anchors[0].at,9)],
    [{...anchors[0],resetAt:resetAt-5000},{...anchors[1],resetAt:resetAt+5000}],
    [...anchors,{...anchors[0],id:'another'}],
  ]) assert.equal(infer(points).size,0)
  const weak:Identity={id:owner,credentials:[{...identities[0].credentials[0],workspaceId:undefined}]}
  assert.equal(infer(anchors,[weak]).size,0)
  const occupied:Evidence={points:anchors,requests:[{...request,id:'different'}]}
  assert.equal(inferByWindow(occupied,actual,now,identities).size,0)
})

test('plan changes preserve account history only when both historical readings agree',()=>{
  const upgraded = [{id:owner,credentials:[{...identities[0].credentials[0],plan:'pro'}]}]
  const infer=(points:Point[])=>inferByWindow({points,requests:[]},actual,now,upgraded)
  assert.equal(infer(anchors).get(request.requestId),owner)
  const conflict={...anchors[0],plan:'pro'}
  assert.equal(infer([...anchors,conflict]).size,0)
  assert.equal(infer([conflict,...anchors]).size,0)
  assert.equal(infer([anchors[0],{...anchors[1],plan:'pro'}]).size,0)
  assert.equal(infer([...anchors,{...anchors[1],id:'another'}]).size,0)
})

test('passive quota snapshots do not cross accounts or overwrite independently observed data',()=>{
  const local:Evidence={points:anchors,requests:[request]}
  assert.deepEqual(responseObservations(local,actual,now),[point(at+100,6)])
  for(const invalid of [
    {...request,id:'another'}, {...request,imported:true}, {...request,input:500},
    {...request,requestId:digest('other')}, {...request,at:at-120000},
  ]) assert.deepEqual(responseObservations({points:anchors,requests:[invalid]},actual,now),[])
  assert.equal(responseObservations({points:[],requests:[request]},actual,now).length,0)
  assert.equal(responseObservations({...local,points:[...anchors,point(at+100,7)]},actual,now).length,0)
  assert.equal(responseObservations({...local,points:[point(at-1000,7),point(at+1000,8)]},actual,now).length,0)
  assert.equal(responseObservations(local,new Map([['response',null]]),now).length,0)
})
