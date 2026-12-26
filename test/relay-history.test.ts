import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtemp, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {codexPlus} from '../server/accounts/codex-plus.ts'
import {groupAccounts} from '../server/accounts/identity.ts'
import {localDay} from '../server/stats/rollout.ts'
import {inferByRelay} from '../server/stats/relayHistory.ts'
import type {readResponseIndex} from '../server/stats/index.ts'

const now=new Date(2025,3,18,21,0).getTime()
const start=new Date(2025,3,16,1,0).getTime()
const resetAt=now+86400000
const hash=(id:string)=>createHash('sha256').update(id).digest('hex')
const email='example@sample.invalid'
const name='ChatGPT Plus · '+email
const claims={sub:'subject',email,'https://api.openai.com/auth':{chatgpt_plan_type:'plus'}}
const token='mock.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.test'
const relay={
  id:'fixture-route',relayMode:'official',name,protocol:'responses',
  authContents:JSON.stringify({tokens:{access_token:token,id_token:token,account_id:'workspace'}}),
}
const gateway={providers:[{relay,enabled:true}]}
const owners=groupAccounts(codexPlus({},gateway,new Set()))
const owner=owners[0].id
const log={
  providerId:relay.id,provider:name,agent:'codex',model:'example-model',calls:2,errors:0,
  tokenMeteredCalls:2,inputTokens:200,cachedTokens:120,outputTokens:32,
}
const record={threadId:'thread',provider:'fixture-provider',model:relay.id+'/'+log.model,at:start,input:100,cached:60,output:16}
const weekly={at:start+100,used:12,plan:'plus',resetAt}
const actual:Awaited<ReturnType<typeof readResponseIndex>>=new Map([
  ['anchored',{...record,weekly}],['extra',{...record,at:start+5000}],
])
const confirmed=new Map([[hash('anchored'),owner]])

async function fixture() {
  const root=await mkdtemp(join(tmpdir(),'codex-console-relay-'))
  const source=(data:object)=>writeFile(join(root,'gateway.json'),JSON.stringify(data))
  const usage=(rows:object[],date=localDay(start))=>writeFile(join(root,'gateway-usage.json'),JSON.stringify({days:{[date]:rows}}))
  const infer=(known=confirmed,records=actual,ids=owners)=>inferByRelay(ids,records,known,now,root)
  await source(gateway)
  await usage([log])
  return {source,usage,infer}
}

test('relay attribution requires a matching official subscription and checks local day and per-model tier totals',async()=>{
  const {usage,infer}=await fixture()
  assert.deepEqual(await infer(),new Map([[hash('extra'),owner]]))
  const half={...log,calls:1,tokenMeteredCalls:1,inputTokens:100,cachedTokens:60,outputTokens:16}
  await usage([{...half,serviceTier:'priority'},half])
  assert.deepEqual(await infer(),new Map([[hash('extra'),owner]]))
  await usage([log],localDay(start-2*3600000))
  assert.equal((await infer()).size,0)
  for (const patch of [
    {calls:1},{errors:1},{tokenMeteredCalls:1},{tokenMeteredCalls:undefined},
    {inputTokens:199},{cachedTokens:119},{cachedTokens:121},{outputTokens:31},
    {agent:'other'},{model:'different'},{providerId:'different'},{provider:'previous account'},
    {inputTokens:-1},{outputTokens:31.5},
  ]) {
    await usage([{...log,...patch}])
    assert.equal((await infer()).size,0,JSON.stringify(patch))
  }
})

test('missing, ambiguous and contradictory independent evidence never assigns a response',async()=>{
  const {usage,infer}=await fixture()
  for(const known of [new Map<string,string>(),new Map([[hash('anchored'),'another']]),
      new Map([...confirmed,[hash('extra'),'']]),new Map([...confirmed,[hash('extra'),owner]])]) {
    assert.equal((await infer(known)).size,0)
  }
  for (const candidate of [
    {...record,model:relay.id+'/other'},{...record,model:'unprefixed'},
    {...record,provider:'different-provider'},{...record,provider:undefined},
    {...record,at:start+3_600_001},
    {...record,at:start+86400000},{...record,weekly:{...weekly,plan:'different'}},
    {...record,weekly:{...weekly,resetAt:resetAt+6000}},
  ]) {
    const index=new Map(actual)
    index.set('extra',candidate)
    assert.equal((await infer(confirmed,index)).size,0)
  }
  const noReading=new Map(actual)
  noReading.set('anchored',record)
  assert.equal((await infer(confirmed,noReading)).size,0)
  const duplicate={id:'other',credentials:[{...owners[0].credentials[0],workspaceId:'alternate',gatewayIds:['elsewhere']}]}
  assert.equal((await infer(confirmed,actual,[...owners,duplicate])).size,0)
  await usage([log,{...log,provider:'other',model:'other'}])
  assert.equal((await infer()).size,0)
})

test('ignores prior slots, backup sign-ins, unverified names, disabled providers and mixed relays',async()=>{
  const {usage,source,infer}=await fixture()
  for (const patch of [
    {accounts:[{disabled:true}]},{relayMode:'pureApi'},{officialMixApiKey:true},{apiKey:'fixture'},
    {enabled:false},{hidden:true},{authContents:'{}'},{name:'different'},{name:'other'+email},
  ]) {
    await source({providers:[{enabled:true,relay:{...relay,...patch}}]})
    await usage([{...log,provider:patch.name??name}])
    assert.equal((await infer()).size,0)
  }
  await usage([log])
  await source({providers:[{relay,enabled:false}]})
  assert.equal((await infer()).size,0)
  await source({providers:[...gateway.providers,...gateway.providers]})
  assert.equal((await infer()).size,0)
})
