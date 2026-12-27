import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Directory } from '../server/routing.ts'
import type { Preferences } from '../server/preferences.ts'
import type { Account, Identity } from '../shared/types.ts'
import { usageReport,usageSource } from '../server/usage.ts'

const identity=(id:string,route:string):Identity=>({
  id,credentials:[{kind:'chatgpt',source:'codex-plus',gatewayIds:[route],ref:route}],
})
const account=(i:Identity,plan:string):Account=>({
  id:i.id,kind:'chatgpt',sources:['codex-plus'],label:plan,plan,status:'ready',
  windows:[{minutes:300,used:20,resetAt:null},{minutes:10080,used:30,resetAt:null}],
})

test('session quota uses the selected display account or a unique gateway route, without fetching or changing routing',async()=>{
  const plus=identity('a'.repeat(64),'one')
  const pro=identity('b'.repeat(64),'two')
  const identities=[plus,pro]
  const accounts=[account(plus,'plus'),account(pro,'pro')]
  const prefs={displayId:null as string|null}
  const source=usageSource({
    configure(){},snapshot:async()=>({identities,accounts}),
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
  prefs.displayId=plus.id
  const [shown]=await read('model')
  assert.equal(shown.key,plus.id)
  assert.equal(shown.report?.status,'available')
  if (shown.report?.status==='available') {
    assert.equal(shown.report.planLabel,'Plus')
    assert.deepEqual(shown.report.windows.map(w=>w.shortLabel),['5h','7d'])
  }
  assert.equal((await source.discover({kind:'global'})).length,2)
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
