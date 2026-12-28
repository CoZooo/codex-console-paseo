import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Directory } from '../server/routing.ts'
import type { Preferences } from '../server/preferences.ts'
import type { Account, Identity } from '../shared/types.ts'
import { modelWindow,sessionAccount,usageReport,usageSource } from '../server/usage.ts'
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

const identity=(id:string,route:string):Identity=>({
  id,credentials:[{kind:'chatgpt',source:'codex-plus',gatewayIds:[route],ref:route}],
})
const account=(i:Identity,plan:string):Account=>({
  id:i.id,kind:'chatgpt',sources:['codex-plus'],label:plan,plan,status:'ready',
  windows:[{minutes:300,used:20,resetAt:null},{minutes:10080,used:30,resetAt:null}],
})

test('session quota follows the selected route, independently of sidebar pinning or global discovery',async()=>{
  const plus=identity('a'.repeat(64),'one')
  const pro=identity('b'.repeat(64),'two')
  const identities=[plus,pro]
  const accounts=[account(plus,'plus'),account(pro,'pro')]
  const prefs={displayId:plus.id}
  let scans=0
  const source=usageSource({
    configure(){},snapshot:async()=>{scans++;return {identities,accounts}},observedSessions:()=>({identities,accounts}),
  } as unknown as Directory,{read:async()=>prefs} as unknown as Preferences,async()=>assert.fail('network'))
  const read=(model:string,provider='codex')=>source.discover({kind:'session',provider,model,env:{}})
  assert.deepEqual(await read('one/model','other'),[])
  assert.deepEqual(await read('model'),[])
  const [row]=await read('two/model')
  assert.equal(row.key,pro.id)
  assert.equal(row.report?.status,'available')
  if (row.report?.status==='available') {
    assert.equal(row.report.planLabel,'Pro')
    assert.deepEqual(row.report.windows.map(w=>[w.shortLabel,w.remainingPct]),[['7d',70]])
  }
  identities.push(identity('c'.repeat(64),'two'))
  assert.deepEqual(await read('two/model'),[])
  prefs.displayId=pro.id
  assert.deepEqual(await read('model'),[])
  const [shown]=await read('one/model')
  assert.equal(shown.key,plus.id)
  assert.equal(shown.report?.status,'available')
  if (shown.report?.status==='available') {
    assert.equal(shown.report.planLabel,'Plus')
    assert.deepEqual(shown.report.windows.map(w=>w.shortLabel),['5h','7d'])
  }
  plus.credentials.push({kind:'chatgpt',source:'codex',ref:'native',current:true})
  assert.deepEqual(await read('one/model'),[])
  assert.equal(scans,0)
  assert.equal((await source.discover({kind:'global'})).length,2)
  assert.equal(scans,1)
  accounts[0].visibility='hide'
  accounts[1].defaultHidden=true
  assert.deepEqual(await source.discover({kind:'global'}),[])
  identities.pop()
  assert.deepEqual(await read('two/model'),[])
  assert.equal((await source.fetch({id:plus.id})).status,'error')
  accounts[1].visibility='show'
  assert.deepEqual((await source.discover({kind:'global'})).map(a=>a.key),[pro.id])
})

test('only a matching full route can carry a previous request across an automatic selection',()=>{
  const a=identity('a','route')
  const b=identity('b','route~backup')
  const both=[a,b]
  const last={model:'route/shared',id:'b'}
  assert.equal(sessionAccount('route/shared',both),undefined)
  assert.equal(sessionAccount('route/shared',both,last),'b')
  assert.equal(sessionAccount('auto/shared',both,last),undefined)
  assert.equal(sessionAccount('other/shared',both,last),undefined)
  assert.equal(sessionAccount('route~backup/shared',both),'b')
  assert.equal(sessionAccount('route/shared',[a],last),'a')
  assert.equal(sessionAccount('shared',both,last),undefined)
  a.credentials.push({source:'magpie',ref:'bird',kind:'chatgpt'})
  assert.equal(sessionAccount('magpie/codex/shared',both),'a')
  assert.equal(sessionAccount('codex/shared',both),'a')
  assert.equal(sessionAccount('magpie/other/shared',both),undefined)
  b.credentials.push({source:'magpie',ref:'other',kind:'chatgpt'})
  assert.equal(sessionAccount('magpie/codex/shared',both),undefined)
})

test('context limits follow the model slug, including the provider, never the display label',async()=>{
  const root=await mkdtemp(join(tmpdir(),'model-catalog-'))
  await mkdir(join(root,'model-catalogs'))
  await writeFile(join(root,'model-catalogs','codex-plus-gateway.json'),JSON.stringify({models:[
    {slug:'first/model',display_name:'Test',context_window:100000},
    {slug:'second/model',display_name:'Test',context_window:200000,effective_context_window_percent:95},
  ]}))
  assert.equal(await modelWindow('first/model',root),100000)
  assert.equal(await modelWindow('second/model',root),190000)
  assert.equal(await modelWindow('other/model',root),undefined)
})

test('expired windows disappear and tier labels do not change the original plan',()=>{
  const a=account(identity('a','one'),'pro_lite')
  const report=usageReport(a)
  assert.equal(report.status,'available')
  if (report.status==='available') assert.equal(report.planLabel,'Prolite')
  assert.equal(a.plan,'pro_lite')
  a.windows[1].resetAt=100
  assert.equal(usageReport(a,100).status,'error')
})
