import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {gunzipSync,gzipSync} from 'node:zlib'
import type {PluginServerContext} from '@getpaseo/plugin/server'
import type {RpcInput} from '@getpaseo/plugin'
import type {History} from '../server/capacity/index.ts'
import type {Directory} from '../server/routing.ts'
import type {Evidence} from '../server/capacity/types.ts'
import {mergeDevices,registerDevices} from '../server/capacity/devices.ts'
import {devicesRpc,packageLimit} from '../shared/devices.ts'
import {weeklyEstimate} from '../server/capacity/estimate.ts'

const now=Date.now()
const resetAt=now+86400000
function hash(text:string|Buffer) {return createHash('sha256').update(text).digest('hex')}
const id=hash('user / workspace A')
function usage(n:number,owner=id,plan='plus',reset=resetAt):Evidence {
  return {
    points:[0,10].map((used,i)=>({id:owner,at:now-(i?1:60)*60000,minutes:10080,plan,used,resetAt:reset})),
    requests:Array.from({length:n},(_,i)=>({
      id:owner,requestId:hash('request / '+i),model:'gpt-5.4',at:now-2_500_000+i*1000,input:700,cached:240,output:300,
    })),
  }
}
async function device(data:Evidence,folder?:string) {
  const root=folder??await mkdtemp(join(tmpdir(),'console-device-'))
  const owner=data.points[0].id
  let run!:(input:RpcInput<typeof devicesRpc>)=>Promise<unknown>
  let invalidated=0
  const server={handle(_rpc:unknown,fn:typeof run){run=fn}} as unknown as PluginServerContext
  const directory={snapshot:async()=>({identities:[{id:owner,credentials:[{
    kind:'chatgpt',workspaceId:'abc',userId:'xyz',email:'private@redacted',accessToken:'private-key',
  }]}]})} as unknown as Directory
  const history={exportEvidence:async()=>data,invalidateDevices:()=>invalidated++} as unknown as History
  registerDevices(server,directory,history,root)
  async function send(input:RpcInput<typeof devicesRpc>) {
    return devicesRpc.output.parse(await run(devicesRpc.input.parse(input)))
  }
  return {
    root, merges:()=>invalidated, merged:()=>mergeDevices(data,now,root),
    inspect:()=>send({id:owner,action:'inspect'}),
    copy:async(page=0)=>(await send({id:owner,action:'export',page})).packet!,
    import:(packet:string)=>send({id:owner,action:'import',packet}),
    clear:()=>send({id:owner,action:'clear'}),
  }
}

test('weekly device export is paged, redacted and idempotent; local measurements win and reversible imported samples only affect capacity',async()=>{
  const sample=usage(1940)
  const source=await device(sample)
  const destination=usage(40)
  destination.requests[0].input=500
  const sink=await device(destination)
  const first=await source.copy(0)
  assert.equal((await source.inspect()).pages,2)
  assert.ok(first.length<packageLimit)
  const payload=gunzipSync(Buffer.from(first.split('.')[2],'base64url')).toString()
  assert.doesNotMatch(payload,/accessToken|private|redacted|request \/|workspace A/)
  assert.equal((await sink.import(first)).added,1560)
  assert.equal((await sink.import(first)).added,0)
  assert.equal((await sink.import(await source.copy(1))).added,340)
  assert.equal((await sink.inspect()).imported,1900)
  assert.equal((await sink.inspect()).local,40)
  const merged=sink.merged()
  assert.equal(merged.requests.length,1940)
  assert.equal(merged.requests.filter(r=>r.imported).length,1900)
  assert.equal(merged.requests.find(r=>r.requestId===destination.requests[0].requestId)?.input,500)
  assert.equal(destination.requests.length,40)
  assert.equal(weeklyEstimate(merged.points,merged.requests,{})?.capacity,19398000)
  assert.deepEqual(merged.points,destination.points)
  const reopened=await device(destination,sink.root)
  assert.equal(reopened.merged().requests.length,1940)
  const echo=await reopened.copy()
  assert.equal(JSON.parse(gunzipSync(Buffer.from(echo.split('.')[2],'base64url')).toString()).rows.length,40)
  await reopened.clear()
  assert.deepEqual(sink.merged(),destination)
  assert.equal(reopened.merges(),1)
})

test('rejects another workspace, cycle or plan and stops using imports after a rollover',async()=>{
  const packet=await (await device(usage(8))).copy()
  const other=await device(usage(1,hash('user / workspace B')))
  const differentPlan=await device(usage(1,id,'pro'))
  const reset=await device(usage(1,id,'plus',resetAt+60000))
  assert.equal((await other.import(packet)).status,'identity')
  assert.equal((await differentPlan.import(packet)).status,'plan')
  assert.equal((await reset.import(packet)).status,'cycle')
  const local=usage(0)
  const sink=await device(local)
  assert.equal((await sink.import(packet)).added,8)
  assert.equal(mergeDevices(local,resetAt+1,sink.root).requests.length,0)
  assert.equal(mergeDevices(usage(0,id,'pro'),now,sink.root).requests.length,0)
})

test('device exchanges stay in the current stint after changing plan twice with the same reset',async()=>{
  const history=usage(5,id,'Pro_Lite')
  const [first,,other,,last]=history.requests
  other.plan='Pro'
  last.plan='prolite'
  history.points.push({...history.points[0],at:last.at-100,used:8})
  const source=await device(history)
  const report=await source.inspect()
  assert.equal(report.local,1)
  const packet=await source.copy()
  const sink=await device(usage(0,id,'prolite'))
  assert.equal((await sink.import(packet)).added,1)
  const [row]=sink.merged().requests
  assert.equal(row.requestId,last.requestId)
  assert.equal(row.plan,'prolite')
  const earlier=usage(1,id,'prolite')
  earlier.requests[0]={...first,requestId:hash('another device')}
  assert.equal((await source.import(await (await device(earlier)).copy())).status,'cycle')
})

test('invalid checksum, impossible counts, duplicate IDs and compressed oversize are rejected before merge',async()=>{
  const sink=await device(usage(0))
  const packet=await (await device(usage(5))).copy()
  const wrap=(data:unknown)=>{
    const bytes=gzipSync(JSON.stringify(data))
    return 'CCW1.'+hash(bytes)+'.'+bytes.toString('base64url')
  }
  const payload=JSON.parse(gunzipSync(Buffer.from(packet.split('.')[2],'base64url')).toString())
  assert.equal((await sink.import(packet.slice(0,-2))).status,'invalid')
  assert.equal((await sink.import(wrap('x'.repeat(500000)))).status,'invalid')
  assert.equal((await sink.import(wrap({...payload,rows:[payload.rows[0],payload.rows[0]]}))).status,'invalid')
  payload.rows[0][4]=payload.rows[0][3]+1
  assert.equal((await sink.import(wrap(payload))).status,'invalid')
  assert.equal(sink.merged().requests.length,0)
})
