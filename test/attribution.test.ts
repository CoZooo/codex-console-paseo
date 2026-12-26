import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { checkpoint, readOwners, storeHistory, withSessionUsage } from '../server/capacity/ledger.ts'
import { Preferences } from '../server/preferences.ts'
import { shownAccount, Directory } from '../server/routing.ts'
import type { Credential } from '../shared/types.ts'
import { quotaMeter } from '../client/pace.ts'
import { sampleResponse } from '../server/capacity/stream.ts'
import { readBody } from '../server/proxy.ts'
import type { Evidence } from '../server/capacity/types.ts'

const now=Date.now()

test('an independent session attributes only its own completed response and passes stream bytes unchanged',async()=>{
  const seen:Evidence[]=[]
  const capture = sampleResponse('chosen',now,{
    'x-codex-primary-window-minutes':'10080',
    'x-codex-primary-used-percent':'14',
    'x-codex-primary-reset-at':String(Math.floor(now/1000)+30000),
  }, data=>seen.push(data))
  const payload = 'data: '+JSON.stringify({type:'response.completed',response:{
    id:'resp123',model:'test',output:[{text:'private-text'}],
    usage:{input_tokens:200,output_tokens:40,input_tokens_details:{cached_tokens:50}},
  }})+'\n\n'
  capture.write(payload.slice(0,19))
  capture.end(payload.slice(19))
  assert.equal((await readBody(capture,2048)).toString(),payload)
  assert.equal(seen[0].points[0].id,'chosen')
  assert.equal(seen[0].points[0].used,14)
  assert.equal(seen[1].requests[0].id,'chosen')
  assert.equal(seen[1].requests[0].cached,50)
  assert.ok(!JSON.stringify(seen).includes('private-text'))
})
const usage={id:'identity',at:now-2000,requestId:'response-a',model:'fixture',input:9,cached:1,output:2}

test('legacy inferences require fresh evidence and old conflicts survive migration',async()=>{
  const root=await mkdtemp(join(tmpdir(),'console-legacy-'))
  const db=new DatabaseSync(join(root,'capacity.sqlite'))
  try {
    db.exec(`CREATE TABLE response_owners(response TEXT PRIMARY KEY,owner TEXT,at INTEGER);
      CREATE TABLE verified_history(response TEXT PRIMARY KEY,owner TEXT,at INTEGER)`)
    const old=db.prepare('INSERT INTO verified_history VALUES (?,?,?)')
    old.run('weak','old',now)
    old.run('collision',null,now)
  } finally {db.close()}
  const conflicts=new Map([['collision','']])
  assert.deepEqual(readOwners(root,true),conflicts)
  checkpoint(withSessionUsage([],new Map()),now,root)
  assert.deepEqual(readOwners(root,true),conflicts)
  storeHistory(['weak','collision'].map(requestId=>({...usage,requestId})),now,root)
  assert.deepEqual(readOwners(root,true,false),conflicts)
  assert.deepEqual(readOwners(root),new Map([['weak',usage.id]]))
})

test('historical attribution survives reopening without becoming independent proof, and exact evidence takes precedence',async()=>{
  const root=await mkdtemp(join(tmpdir(),'console-attribution-'))
  const batch=withSessionUsage([{requests:[usage],points:[]}],new Map())
  checkpoint({...batch,requests:[],points:[{id:usage.id,minutes:10080,at:now,resetAt:now+60000,used:7}]},now,root)
  const request=batch.requests[0]
  storeHistory([request],now,root)
  assert.equal(readOwners(root).get(request.requestId),request.id)
  assert.equal(readOwners(root,true,false).has(request.requestId),false)
  storeHistory([{...request,id:'other'}],now,root)
  assert.equal(readOwners(root,true,false).get(request.requestId),'')
  checkpoint(batch,now,root)
  assert.equal(readOwners(root,true,false).get(request.requestId),request.id)
})

test('a reused gateway slot cannot reassign earlier calls, and yearly attribution outlives weekly samples', async()=>{
  const root=await mkdtemp(join(tmpdir(),'console-owners-'))
  const first={...usage,relay:'slot'}
  const second={...first,id:'new-owner'}
  const put=(at:number,requests:typeof first[])=>checkpoint(withSessionUsage([{points:[],requests}],new Map()),at,root)
  put(now,[first])
  const changed=put(now+1000,[second])
  assert.deepEqual(changed.requests.map(r=>r.id),['identity'])
  const active=put(now+2000,[second,{...second,requestId:'response-b',at:now+1500}])
  assert.equal(active.requests.length,2)
  assert.equal(put(now+35*86400000,[]).requests.length,0)
  assert.deepEqual([...readOwners(root).values()].sort(),['identity','new-owner'])
})

test('native response counts override a duplicate gateway reading, survive rotation and reject conflicting attribution', async () => {
  const dir=await mkdtemp(join(tmpdir(),'console-usage-'))
  const native=new Map([['response-a',{...usage,threadId:'thread-1',model:'upstream/'+usage.model}]])
  const batch=withSessionUsage([{points:[],requests:[usage,usage]}],native)
  const first=checkpoint(batch,now,dir)
  assert.equal(first.requests.length,1)
  assert.equal(first.requests[0].model,'upstream/'+usage.model)
  assert.ok(!JSON.stringify(first).includes('response-a'))
  const next=checkpoint(withSessionUsage([],new Map()),now+10000,dir)
  assert.deepEqual(next.requests,first.requests)
  const other=withSessionUsage([{points:[],requests:[{...usage,id:'other-workspace'}]}],native)
  assert.deepEqual(checkpoint(other,now+20000,dir).requests,[])
  assert.deepEqual(checkpoint(batch,now+25000,dir).requests,[])
})

test('an identical response id alone cannot override contradictory time or usage',()=>{
  for(const patch of [{at:now-86400000},{input:usage.input+1},{output:usage.output+1},{cached:usage.cached+1}]) {
    const native=new Map([[usage.requestId,{...usage,threadId:'thread',...patch}]])
    const result=withSessionUsage([{requests:[usage],points:[]}],native)
    assert.equal(result.requests.length,0)
    assert.equal(result.collisions.size,1)
    const duplicate=withSessionUsage([{requests:[usage,{...usage,...patch}],points:[]}],new Map())
    assert.equal(duplicate.requests.length,0)
    assert.equal(duplicate.collisions.size,1)
  }
})

test('sidebar locks both windows to one identity independently of routing and persists after restart', async () => {
  const dir=await mkdtemp(join(tmpdir(),'console-display-'))
  const prefs=new Preferences(dir)
  const credentials:Credential[]=['user-1','user-2'].map((userId,i)=>({
    userId,workspaceId:'team',ref:userId,accessToken:'fake-'+i,source:'codex',kind:'chatgpt',
    windows:[{minutes:10080,used:i?88:12,resetAt:now+100000},...(i ? [] : [{minutes:300,used:4,resetAt:now+60000}])],
  }))
  const directory=new Directory(async()=>({issues:[],credentials}))
  const {accounts}=await directory.snapshot()
  await prefs.update({displayId:accounts[1].id,defaultId:accounts[0].id})
  const saved=await new Preferences(dir).read()
  const account=shownAccount(accounts,saved.displayId)
  assert.equal(quotaMeter(account,300,now).value,null)
  assert.equal(quotaMeter(account,10080,now).value,12)
  assert.equal(saved.defaultId,accounts[0].id)
  assert.equal(saved.rotation,false)
  assert.equal(saved.enabled,false)
  assert.equal(shownAccount(accounts.slice(0,1),saved.displayId),undefined)
  directory.configure({...saved,excluded:[accounts[1].id],strategy:'priority'})
  const remaining=await directory.snapshot()
  assert.equal(directory.candidates(remaining.accounts).length,1)
  assert.equal(shownAccount(remaining.accounts,saved.displayId)?.id,accounts[1].id)
})
