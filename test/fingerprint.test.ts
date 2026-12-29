import assert from 'node:assert/strict'
import {mkdtemp} from 'node:fs/promises'
import type {IncomingMessage} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Readable} from 'node:stream'
import {setImmediate} from 'node:timers/promises'
import {test} from 'node:test'
import {fingerprintRpc,modelEfforts,type FingerprintState,type Job,type Command,type Source} from '../shared/fingerprint.ts'
import {Fingerprints} from '../server/fingerprint/index.ts'
import {FingerprintHistory} from '../server/fingerprint/history.ts'
import {catalogEfforts,protocols,subscriptionSources,type Catalog,type Sender} from '../server/fingerprint/sources.ts'
import type {Account,Identity} from '../shared/types.ts'
import {generateChallenges} from '../server/fingerprint/core.ts'

const start:Command={action:'start',targets:[{account:'test',model:'one'},{account:'test',model:'two'}],
  timeout:30,effort:'high',parallel:1}
const reply=Array.from({length:340},(_,i)=>String(i%355+1)).join(',')
const ok=(content=reply)=>Object.assign(Readable.from([Buffer.from(JSON.stringify({
  model:'served',choices:[{message:{content},finish_reason:'stop'}],
}))]),{statusCode:200,headers:{'content-type':'application/json'}}) as unknown as IncomingMessage

async function fixture(send:Sender['send'],efforts?:Source['efforts']) {
  const root=await mkdtemp(join(tmpdir(),'fp-history-'))
  const history=new FingerprintHistory(root)
  const versions:string[]=[]
  let info={version:'a'.repeat(40),models:['a','b'],samples:44,builtAt:'2026-01-10',checkedAt:Date.now()}
  const bank={
    info:async()=>info,
    update:async()=>info={...info,version:'b'.repeat(40)},
    load:async(version=info.version)=>{
      versions.push(version)
      return {info:{...info,version},score:(inputs:{text:string}[])=>{
        const used_outputs=inputs.filter(x=>x.text).length
        return {used_outputs,sequence:{model_like:true},results:[{model:'a',display_name:'A',family_name:'family',
          probability:used_outputs===3?0.82:null,score:1.24}]}
      }}
    },
  }
  let catalogs=0
  const catalog=async():Promise<Catalog>=>{
    catalogs++
    return {sources:[{id:'test',kind:'magpie',models:['one','two'],name:'test',efforts}],
      resolve:t=>t.account==='test'?{protocol:'chat_completions',send}:undefined}
  }
  const open=()=>new Fingerprints(bank,catalog,history)
  return {open,history,versions,bank,catalogs:()=>catalogs}
}

async function waitFor(engine:Fingerprints,ready:(state:FingerprintState)=>boolean) {
  for(let i=0;i<100;i++){
    const state=await engine.handle({action:'state'})
    if (ready(state)) return fingerprintRpc.output.parse(state)
    await setImmediate()
  }
  throw Error('not settled')
}
const done=(engine:Fingerprints)=>waitFor(engine,s=>s.active?.state!=='running' && !s.updating)

test('legacy batches without per-model effort retry with the original questions, global effort and bank',async()=>{
  const sent:string[]=[]
  const fx=await fixture(async(prompt,effort)=>{
    assert.equal(effort,'high')
    sent.push(prompt)
    if (sent.length===2) throw Error('confidential failure')
    if (sent.length===6) return ok('not enough 1, 2, 3')
    return ok()
  })
  let engine=fx.open()
  await engine.handle(start)
  const first=(await done(engine)).active!
  assert.equal(first.ok,4)
  assert.equal(first.failed,2)
  assert.equal(first.targets[0].samples[1].error,'network')
  assert.equal(first.targets[1].samples[2].error,'insufficient')
  assert.equal(first.targets[1].ranking[0].probability,null)
  assert.deepEqual(sent.slice(0,3),sent.slice(3))
  assert.equal(JSON.stringify(first).includes('confidential'),false)
  await engine.handle({action:'update'})
  await done(engine)
  engine.dispose()
  engine=fx.open()
  assert.equal(fingerprintRpc.input.safeParse({action:'retry',id:first.id,sample:1}).success,false)
  assert.equal((await engine.handle({action:'retry',id:first.id,target:0,sample:0})).error,'noFailures')
  await engine.handle({action:'retry',id:first.id,target:0,sample:1})
  const middle=(await done(engine)).active!
  assert.equal(middle.ok,5)
  assert.equal(middle.targets[0].ranking[0].probability,0.82)
  assert.deepEqual(middle.targets[1],JSON.parse(JSON.stringify(first.targets[1])))
  await engine.handle({action:'retry',id:first.id})
  const final=await done(engine)
  assert.equal(final.active?.ok,6)
  assert.equal(final.history.length,1)
  assert.deepEqual(final.active?.targets.map(t=>t.samples.map(s=>s.attempts)),[[1,2,1],[1,1,2]])
  assert.deepEqual(sent.slice(6),[sent[1],sent[5]])
  assert.deepEqual(fx.versions,[first.version,first.version,first.version])
  assert.notEqual(first.version,final.bank?.version)
  await engine.handle({action:'clear'})
  assert.deepEqual((await done(fx.open())).history,[])
})

test('mixed efforts survive the RPC, history and a retry of just the failed model',async()=>{
  const sent:string[]=[]
  const fx=await fixture(async(_prompt,effort)=>{
    sent.push(effort)
    if (effort==='ultra' && sent.filter(e=>e==='ultra').length===1) throw Error('network')
    return ok()
  },{one:['max'],two:['ultra']})
  const engine=fx.open()
  await engine.handle(fingerprintRpc.input.parse({...start,targets:[
    {account:'test',model:'one',effort:'max'},{account:'test',model:'two',effort:'ultra'},
  ]}))
  const job=(await done(engine)).active!
  assert.equal(job.ok,5)
  assert.deepEqual(sent,['max','max','max','ultra','ultra','ultra'])
  assert.equal(job.targets[1].samples[0].error,'network')
  engine.dispose()
  const reopened=fx.open()
  const saved=(await done(reopened)).active!
  assert.deepEqual(saved.targets.map(t=>t.effort),['max','ultra'])
  await reopened.handle({action:'retry',id:job.id})
  const retried=(await done(reopened)).active!
  assert.equal(retried.ok,6)
  assert.deepEqual(sent.slice(6),['ultra'])
  assert.deepEqual(retried.targets[0],saved.targets[0])
})

test('an unsupported explicit effort sends no requests for that model or silent fallback',async()=>{
  const sent:string[]=[]
  const fx=await fixture(async(_prompt,effort)=>{sent.push(effort);return ok()},{one:['high'],two:[]})
  const engine=fx.open()
  await engine.handle(fingerprintRpc.input.parse({...start,targets:[
    {account:'test',model:'one',effort:'max'},{account:'test',model:'two',effort:'default'},
  ]}))
  const job=(await done(engine)).active!
  assert.ok(job.targets[0].samples.every(s=>s.state==='failed' && s.error==='unsupported' && s.attempts===0))
  assert.equal(job.ok,3)
  assert.deepEqual(sent,['default','default','default'])
})

test('cancel stops running work and leaves completed samples intact; duplicate launches cannot spend quota',async()=>{
  let calls=0
  const fx=await fixture(async(_prompt,_effort,signal)=>{
    if (++calls===2) await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
    return ok()
  })
  const engine=fx.open()
  const result=await engine.handle(start)
  const id=result.active!.id
  await waitFor(engine,()=>calls===2)
  assert.equal((await engine.handle(start)).error,'busy')
  assert.equal((await engine.handle({action:'update'})).error,'busy')
  assert.equal((await engine.handle({action:'cancel',id:'wrong'})).error,'missing')
  await engine.handle({action:'cancel',id})
  const job=(await done(engine)).active!
  assert.equal(job.state,'cancelled')
  assert.equal(job.ok,1)
  assert.equal(job.failed,5)
  assert.equal(calls,2)
  await engine.handle({action:'retry',id})
  assert.equal((await done(engine)).active!.ok,6)
  assert.equal(calls,7)
})

test('manual analysis never opens a gateway or keeps pasted prose, even after an interrupted save',async()=>{
  const fx=await fixture(async()=>assert.fail())
  const engine=fx.open()
  const prompts=generateChallenges()
  await engine.handle({action:'manual',prompts,replies:['private note '+reply,reply,'']})
  const job=(await done(engine)).active!
  assert.equal(job.ok,2)
  assert.ok(!JSON.stringify(fx.history.recent()).includes('private note'))
  assert.equal((await engine.handle({action:'retry',id:job.id})).error,'missing')
  assert.equal(fx.catalogs(),0)
  const interrupted:Job={...job,state:'running',manual:false}
  interrupted.targets[0].samples[2].state='running'
  fx.history.save(interrupted)
  assert.equal((await done(fx.open())).active?.state,'cancelled')
})

test('a gateway catalog preserves the native text protocol and excludes media and routing groups',()=>{
  const items=[{id:'one/s',native_endpoints:['/v1/responses']},{id:'two/s',native_endpoints:['/v1/messages']},
    {id:'audio/s',modalities:{output:['audio']}},{id:'key/s',type:'embedding'},{id:'img/t',kind:'image'},
    {id:'group/s'},{id:'proxy/id',magpie_cards:[]},{id:'chat/s'}]
  assert.deepEqual([...protocols(items,'magpie')],[['one/s','responses'],['two/s','messages'],['chat/s','chat_completions']])
})

test('effort metadata is route-specific and an explicit empty list overrides cached levels',()=>{
  const models=['one/shared','two/shared','three/shared','four/shared']
  const efforts=catalogEfforts([
    {id:'one/shared',supported_reasoning_levels:[{effort:'max'},{effort:'MAX'},{effort:'invalid'}]},
    {id:'two/shared',reasoning_levels:[]},{id:'three/shared'},
  ],[
    {slug:'one/shared',reasoning_levels:['low']},{slug:'two/shared',reasoning_levels:['high']},
    {slug:'three/shared',reasoning_levels:['ultra']},{slug:'shared',reasoning_levels:['max']},
  ])(models)
  assert.deepEqual(efforts,{'one/shared':['max'],'two/shared':[],'three/shared':['ultra']})
  const source:Source={id:'test',kind:'codex-plus',name:'test',models,efforts}
  assert.deepEqual(modelEfforts(source,'two/shared'),[])
  assert.deepEqual(modelEfforts(source,'four/shared'),['low','medium','high','xhigh'])
})

test('subscription effort uses the account route, not another workspace, a pool alias or a shared parent',()=>{
  const accounts:Account[]=['a','b'].map((id,i)=>({id,kind:'chatgpt',status:'ready',windows:[],
    label:'member',workspace:'team-'+id,plan:i?'plus':'prolite',sources:i?['codex','codex-plus','magpie']:['codex-plus']}))
  const identities:Identity[]=accounts.map(({id})=>({id,credentials:[{
    source:'codex-plus',kind:'chatgpt',ref:id,gatewayIds:[id,'shared~'+id],
  }]}))
  identities[1].credentials.push({kind:'chatgpt',source:'magpie',ref:'login',fingerprintPin:'pin'})
  const route:Source={kind:'codex-plus',id:'codex-plus',name:'Codex++',
    models:['a/gpt-example','b/gpt-example','auto/gpt-example','shared/gpt-other','third/gpt-unrelated','a/gpt-empty'],
    efforts:{'a/gpt-example':['high','max','ultra','persistent'],'b/gpt-example':['low','high'],
      'auto/gpt-example':['low','ultra'],'shared/gpt-other':['max'],'third/gpt-unrelated':['max'],'a/gpt-empty':[]}}
  const pin:Source={kind:'magpie',id:'pin',name:'Magpie',models:['codex/gpt-bird'],efforts:{'codex/gpt-bird':['ultra']}}
  const [a,b]=subscriptionSources(accounts,identities,[{slug:'gpt-empty',reasoning_levels:['high']},
    {slug:'gpt-native',reasoning_levels:['low','medium']}],[route,pin])
  assert.equal(a.name,'Codex++ · Prolite · member · team-a')
  assert.equal(b.name,'Codex / Codex++ / Magpie · Plus · member · team-b')
  assert.deepEqual(a.models,['gpt-empty','gpt-example','gpt-native'])
  assert.deepEqual(modelEfforts(a,'gpt-example'),['high','max','ultra','persistent'])
  assert.deepEqual(modelEfforts(a,'gpt-empty'),[])
  assert.deepEqual(modelEfforts(b,'gpt-empty'),['high'])
  assert.deepEqual(modelEfforts(b,'gpt-example'),['low','high'])
  assert.deepEqual(modelEfforts(b,'gpt-bird'),['ultra'])
  assert.deepEqual(modelEfforts(a,'gpt-native'),['low','medium'])
  assert.ok(!b.models.includes('gpt-other'))
  assert.equal(fingerprintRpc.output.parse({catalog:[a,b],history:[],updating:false}).catalog?.length,2)
})

test('offline first use preserves the manual samples for editing without sending prompts',async()=>{
  const fx=await fixture(async()=>assert.fail())
  const engine=new Fingerprints({...fx.bank,info:async()=>undefined,update:async()=>{throw Error('proxy')}},
    async()=>assert.fail(),fx.history)
  const prompts=generateChallenges()
  await engine.handle({action:'manual',prompts,replies:[reply,reply,'']})
  const state=await done(engine)
  assert.equal(state.bankError,'proxy')
  const saved=fx.history.recent()[0]
  assert.equal(saved.ok,2)
  assert.equal(saved.targets[0].samples[1].numbers?.length,prompts[1].expected_count)
  assert.equal(saved.state,'failed')
})

test('cancellation during discovery never reports an unavailable model or sends a request',async()=>{
  const fx=await fixture(async()=>assert.fail())
  let entered=false
  const engine=new Fingerprints(fx.bank,async signal=>{
    entered=true
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
    return {sources:[],resolve:()=>undefined}
  },fx.history)
  const first=await engine.handle(start)
  await waitFor(engine,()=>entered)
  await engine.handle({action:'cancel',id:first.active!.id})
  const state=await done(engine)
  assert.ok(state.active!.targets.every(t=>t.samples.every(s=>s.state==='cancelled' && !s.attempts)))
})

test('retrying a ranking failure reuses all successful samples even if the gateway is gone',async()=>{
  const fx=await fixture(async()=>ok())
  const good=fx.bank.load
  const broken=new Fingerprints({...fx.bank,load:async()=>({...await good(),score:()=>{throw Error('scoring')}})},
    async()=>({sources:[],resolve:()=>({protocol:'responses',send:async()=>ok()})}),fx.history)
  await broken.handle(start)
  const job=(await done(broken)).active!
  assert.equal(job.ok,6)
  assert.equal(job.targets[0].error,'scoring')
  const fresh=fx.open()
  await fresh.handle({action:'retry',id:job.id})
  const result=(await done(fresh)).active!
  assert.equal(result.targets[0].ranking[0].probability,0.82)
  assert.equal(fx.catalogs(),0)
})
