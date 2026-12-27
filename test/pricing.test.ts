import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Preferences } from '../server/preferences.ts'
import { ResetTracker } from '../server/resets/index.ts'
import { consolidatePrices, effectivePrice, estimate, pricingKey, standardPrice } from '../shared/pricing.ts'
import { price, pricingRpc, resetPricingRpc, priceRpc } from '../shared/contracts.ts'
import { enrich, weeklyEstimate } from '../server/capacity/estimate.ts'
import type { Account, Price } from '../shared/types.ts'
import contribute from '../index.server.ts'
import type { PluginServerContext } from '@getpaseo/plugin/server'

const model='gpt-6.3-astra'
const gateway='proxy/native-11111111-2222-4333-8444-555555555555/'+model
const id='identity-one'
const resetAt=604800000
const point=(at:number,used:number)=>({at,resetAt,used,minutes:10080,id})
const request=(i:number,name=gateway)=>({
  id,at:i*1000,requestId:'r'+i,model:name,input:300000,output:3000,cached:210000,
})
const rows=Array.from({length:10},(_,i)=>request(i+1))
const anchors=[point(0,0),point(5000,5),point(10000,10)]
const rate:Price={input:2,cached:1,output:10,longContextThreshold:270000,longInput:5,longCached:2,longOutput:18}

test('auto routing shares one standard or custom price with the bare model, including nested routes',()=>{
  const name='gpt-6.1-sol'
  const alias='auto/'+name
  const existing=consolidatePrices({[alias]:rate})
  assert.deepEqual(Object.keys(existing),[name])
  for(const raw of [alias,'magpie/auto/'+name,'AUTO/'+name+'-high',name]){
    assert.equal(pricingKey(raw),name)
    assert.deepEqual(standardPrice(raw),standardPrice(name))
    assert.equal(estimate(request(4,raw),existing),0.924)
  }
  assert.equal(pricingKey('auto/team-model'),'team-model')
  assert.equal(pricingKey('another-vendor/'+name),name)
  assert.equal(pricingKey('native/'), '')
})

test('old routed overrides migrate to one model and the bare price takes priority in either order',()=>{
  const fallback={input:0,cached:0,output:0}
  const route='vendor/pool/team-model'
  assert.deepEqual(consolidatePrices({[route]:rate}),{'team-model':rate})
  for(const old of [{[route]:fallback,'team-model':rate},{'team-model':rate,[route]:fallback}]){
    const saved=consolidatePrices(old)
    assert.deepEqual(saved,{'team-model':rate})
    assert.equal(estimate(request(1,'another/team-model'),saved),0.924)
  }
  const missing=rows.map((r,i)=>({...r,model:i%2?route:'another/team-model'}))
  assert.deepEqual(weeklyEstimate(anchors,missing,{})?.unpricedModels,['team-model'])
  assert.equal(weeklyEstimate(anchors,missing,{'team-model':rate})?.dollars?.toFixed(2),'92.40')
})

test('gateway aliases share one price; changing tier updates the full request, not just excess tokens',()=>{
  for(const name of [model,'chatgpt-7/'+model,gateway,'OpenAI/GPT-6.3-ASTRA-2026-01-02 (High)']) {
    assert.equal(pricingKey(name),model)
    assert.deepEqual(standardPrice(name),standardPrice(model))
    assert.equal(estimate({...request(1,name)},{[model]:rate}),0.924)
    assert.equal(effectivePrice({input:270000,model:name},{[model]:rate})?.input,2)
  }
  assert.deepEqual(standardPrice('other/'+model),standardPrice(model))
  assert.equal(price.safeParse({...rate,longCached:undefined}).success,false)
  assert.equal(price.safeParse({...rate,longInput:-1}).success,false)
  assert.equal(price.safeParse({...rate,longContextThreshold:0}).success,false)
})

test('exactly 20% unpriced retains a disclosed partial estimate, higher blocks money only',()=>{
  const partial=rows.map((r,i)=>i<2?{...r,model:'unpriced'}:r)
  const first=weeklyEstimate(anchors,partial,{[model]:rate})!
  assert.equal(first.pricedRequests,8)
  assert.equal(first.blockedByUnpriced,false)
  assert.deepEqual(first.unpricedModels,['unpriced'])
  assert.equal(first.dollars?.toFixed(2),'73.92')
  assert.equal(first.dollarsLeft?.toFixed(2),'66.53')
  partial[2]={...partial[2],model:'unpriced'}
  const second=weeklyEstimate(anchors,partial,{[model]:rate})!
  assert.equal(second.blockedByUnpriced,true)
  assert.equal(second.capacity,first.capacity)
  assert.equal(second.dollars,undefined)
  const zero={input:0,cached:0,output:0}
  assert.equal(weeklyEstimate(anchors,partial,{[model]:zero,unpriced:zero})!.dollars,0)
})

test('manual sampling restricts both cost and tokens to the chosen window and applies the latest remaining fraction',()=>{
  const account:Account={id,label:'test',kind:'chatgpt',sources:['codex'],windows:[],status:'ready'}
  const other={...account,id:'identity-two'}
  const data={points:[...anchors,point(15000,35),...anchors.map(p=>({...p,id:other.id}))],
    requests:[...rows,...rows.map(r=>({...r,id:other.id,requestId:'op'+r.requestId}))]}
  enrich([account,other],data,{[model]:rate},20000,{[id]:{resetAt,start:0,end:5000}})
  assert.equal(account.weekly?.sampleRequests,5)
  assert.equal(account.weekly?.samplePercent,5)
  assert.equal(account.weekly?.dollarsLeft?.toFixed(2),'60.06')
  assert.equal(account.weekly?.sampleCached,1050000)
  assert.equal(other.weekly?.sampleRequests,10)
  assert.equal(other.weekly?.calibration,undefined)
  enrich([account],data,{[model]:rate},20000,{[id]:{resetAt:resetAt-604800000,start:0,end:5000}})
  assert.equal(account.weekly?.calibration,undefined)
})

test('price RPC works without any usage, persists edits, and restores one or all without changing routing', async t=>{
  t.mock.method(ResetTracker.prototype,'register',()=>()=>{})
  const root=await mkdtemp(join(tmpdir(),'console-price-'))
  const keys=['CODEX_HOME','CODEX_PLUS_STATE_DIR','XDG_CONFIG_HOME','PASEO_HOME']
  const before={...process.env}
  for(const key of keys)process.env[key]=root
  t.after(()=>{for(const key of keys)if(before[key]===undefined)delete process.env[key];else process.env[key]=before[key]})
  const handlers=new Map<string,(value:unknown,context:unknown)=>Promise<unknown>>()
  const close=contribute({
    handle({name}:{name:string},fn:(input:unknown,ctx:unknown)=>Promise<unknown>){handlers.set(name,fn)},
    addHook(){return ()=>{}},registerUsageSource(){},
  } as unknown as PluginServerContext)
  t.after(()=>close())
  const invoke=async (contract:typeof pricingRpc|typeof priceRpc|typeof resetPricingRpc,input:unknown)=>
    contract.output.parse(await handlers.get(contract.name)!(contract.input.parse(input),{}))
  const load=async()=>pricingRpc.output.parse(await invoke(pricingRpc,{})).models
  assert.ok((await load()).some(m=>m.model===model&&m.standard&&!m.seen))
  await invoke(priceRpc,{model:gateway,price:rate})
  await invoke(priceRpc,{model:'demo-another',price:rate})
  assert.deepEqual((await load()).find(m=>m.model===model)?.custom,rate)
  const saved=await new Preferences().read()
  assert.deepEqual(saved.prices[model],rate)
  assert.equal(weeklyEstimate(anchors,rows,saved.prices)!.dollars?.toFixed(2),'92.40')
  await invoke(priceRpc,{model,price:null})
  const restored=await new Preferences().read()
  assert.deepEqual(Object.keys(restored.prices),['demo-another'])
  assert.equal(weeklyEstimate(anchors,rows,restored.prices)!.dollars,weeklyEstimate(anchors,rows,{})!.dollars)
  assert.ok(!resetPricingRpc.input.safeParse({confirm:false}).success)
  await invoke(resetPricingRpc,{confirm:true})
  assert.deepEqual((await new Preferences().read()).prices,{})
  assert.equal((await new Preferences().read()).enabled,false)
})
