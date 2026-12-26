import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {plusArchive} from '../server/stats/plusArchive.ts'
import {plusHistory} from '../server/capacity/plus.ts'
import {localDay} from '../server/stats/rollout.ts'
import type {Identity} from '../shared/types.ts'

const now=new Date(2026,11,21,11,0).getTime(), at=now-5000
const before='before@example.invalid'
const name='ChatGPT Plus · '+before
const current:Identity={id:'current',credentials:[{
  kind:'chatgpt',source:'codex',ref:'synthetic',email:'after@example.invalid',userId:'new-sub',
  chatgptUserId:'stable',workspaceId:'own',plan:'plus',
}]}
const response='r1'
const key=createHash('sha256').update(response).digest('hex')
const call={model:'asked',threadId:'one',at,input:100,cached:75,output:20}
const actual=new Map([[response,call]])

test('a reused Codex++ route cannot assign prior or ambiguous calls on first import',async()=>{
  const root=await mkdtemp(join(tmpdir(),'plus-requests-'))
  const login={...current.credentials[0],source:'codex-plus' as const,scope:'current-scope',gatewayIds:['route']}
  const account={id:current.id,credentials:[login]}
  const label='ChatGPT Plus · '+login.email
  const log={relayId:'route',success:true,timestampMs:at,model:'served',usage:{inputTokens:45,outputTokens:4,cachedTokens:12}}
  const lines=[name,undefined,'custom',label+' '+before,label.toUpperCase()]
    .map((relayName,i)=>JSON.stringify({...log,relayName,finalResponseId:'response-'+i}))
  await writeFile(join(root,'request-log.jsonl'),lines.join('\n'))
  const run=async (users:Identity[]=[account])=>(await plusHistory(users,now,root)).requests
  const daily=(...labels:string[])=>writeFile(join(root,'gateway-usage.json'),JSON.stringify({days:{
    [localDay(at)]:labels.map(provider=>({provider,providerId:'route',agent:'codex'})),
  }}))
  const direct=await run()
  assert.deepEqual(direct.map(r=>[r.id,r.requestId]),[[current.id,'response-4']])
  assert.doesNotMatch(JSON.stringify(direct),/@/)
  await daily(label)
  assert.deepEqual(await run(),direct)
  for(const patch of [{email:before},{gatewayIds:['another'],workspaceId:'other'}]){
    assert.deepEqual(await run([account,{id:'other',credentials:[{...login,...patch}]}]),[])
  }
  await daily(name)
  assert.deepEqual(await run(),[])
  await daily(name,label)
  assert.deepEqual(await run(),[])
})

function profile(plan='plus',workspace='own',user='stable'){
  const claims={sub:'old-sub',email:before,'https://api.openai.com/auth':{
    chatgpt_account_id:workspace,chatgpt_user_id:user,chatgpt_plan_type:plan,
  }}
  const token='fake.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.mock'
  return {
    relayMode:'official',protocol:'responses',
    authContents:JSON.stringify({tokens:{account_id:workspace,id_token:token,access_token:token}}),
  }
}
async function fixture() {
  const root=await mkdtemp(join(tmpdir(),'plus-evidence-'))
  const ledger=join(root,'usage-history','instance')
  await mkdir(ledger,{recursive:true})
  const settings=(...relayProfiles:object[])=>writeFile(join(root,'settings.json'),JSON.stringify({relayProfiles}))
  const usage=(provider=name)=>writeFile(join(root,'gateway-usage.json'),JSON.stringify({days:{
    [localDay(at)]:[{providerId:'old',provider,agent:'codex',model:'served',tokenMeteredCalls:1}],
  }}))
  await settings(profile(),profile('team','organization'))
  await usage()
  const path=join(ledger,'usage-provider-cache.sqlite')
  const db=new DatabaseSync(path)
  db.exec('CREATE TABLE completed_proxy_requests(id INTEGER PRIMARY KEY, at INTEGER, data TEXT); CREATE TABLE completed_proxy_request_extra(id INTEGER PRIMARY KEY,data TEXT);')
  const add=(id:number,label:string)=>{
    const data={timestampMs:at,success:true,statusCode:200,threadId:'one',model:'asked',upstreamModel:'served',
      relayId:'old',relayName:label,usage:{inputTokens:100,outputTokens:20,cachedTokens:75}}
    const extra={final_response_id:response,cached_tokens_known:true,cached_tokens:75}
    db.prepare('INSERT INTO completed_proxy_requests VALUES(?,?,?)').run(id,at,JSON.stringify(data))
    db.prepare('INSERT INTO completed_proxy_request_extra VALUES(?,?)').run(id,JSON.stringify(extra))
  }
  add(1,name)
  return {add,db,settings,usage,run:(records=actual,users=[current])=>plusArchive(users,records,now,root)}
}

test('historical renamed login needs an exact stable user and workspace plus unique plan and daily route',async t=>{
  const {run,db,settings,usage}=await fixture()
  t.after(()=>db.close())
  assert.deepEqual(await run(),new Map([[key,current.id]]))
  assert.equal((await run(actual,[current,{...current,id:'other'}])).size,0)
  await usage('other')
  assert.equal((await run()).get(key),'')
  await usage()
  for(const old of [profile('plus','other'),profile('plus','own','unrelated'),profile('team'),
    {...profile(),relayMode:'pureApi'}, {...profile(),officialMixApiKey:true}]){
    await settings(old)
    assert.equal((await run()).size,0)
  }
  await settings(profile(),profile('plus','another'))
  assert.equal((await run()).size,0)
})

test('response identity, thread, usage, model, time and conflicting archives are reconciled conservatively',async t=>{
  const {run,db,add}=await fixture()
  t.after(()=>db.close())
  assert.equal((await run(new Map([['other-response',call]]))).size,0)
  for(const patch of [{input:101},{output:21},{cached:74},{threadId:'other'},{model:'different'},{at:at-120000}]) {
    assert.equal((await run(new Map([[response,{...call,...patch}]]))).get(key),'')
  }
  add(2,'different provider')
  assert.equal((await run()).get(key),'')
})
