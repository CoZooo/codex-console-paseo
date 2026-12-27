import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { PluginHandlerContext, PluginServerContext } from '@getpaseo/plugin/server'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Controls } from '../server/controls.ts'
import { Gateway } from '../server/gateway.ts'
import { Preferences } from '../server/preferences.ts'
import { Directory } from '../server/routing.ts'
import { accountKey, pendingKey, workspaceKey, migrateRpc, workspaceRpc, settingsRpc } from '../shared/controls.ts'
import { reopenSessionRpc } from '../shared/switching.ts'

const failed={kind:'failed' as const,error:{message:'test quota'}}
async function scenario(t:TestContext) {
  const root=await mkdtemp(join(tmpdir(),'console-controls-'))
  const settings=new Preferences(root)
  const directory=new Directory(async()=>({issues:[],credentials:['a','b'].map(ref=>({
    kind:'chatgpt',source:'codex',ref,userId:ref,workspaceId:'user-space',accessToken:'fake-'+ref,
  }))}))
  const [a,b]=(await directory.snapshot()).accounts.map(a=>a.id)
  const gateway=new Gateway(directory)
  gateway.rotation=true
  gateway.defaultId=a
  const handlers=new Map<string,(input:unknown,ctx:unknown)=>Promise<unknown>>()
  const server={handle({name}:{name:string},handler:(input:unknown,ctx:unknown)=>Promise<unknown>){
    handlers.set(name,handler)
  }} as unknown as PluginServerContext
  const controls=new Controls(server,settings,gateway,directory,async()=>({host:'127.0.0.1',port:1}))
  t.after(()=>{controls.dispose();gateway.close()})
  await settings.update({enabled:true,rotation:true,defaultId:a})
  await gateway.bind('one',null)
  const binding=gateway.forAgent('one')!
  binding.workspaceId='project'
  const metadata:Record<string,string|null>={[accountKey]:'auto'}
  const workspace:Record<string,string|null>={}
  const state={status:'idle',activeTurn:false,pendingPermissions:[] as number[],lastUserMessageAt:'now'}
  const queue={held:false,items:[] as string[]}
  const sent:string[]=[]
  const behavior={rejectSend:false,reloadCount:0,failReload:false}
  const api={
    agents:{ref:(id:string)=>({
      async refresh(){return {agent:{...state,id,metadata:id==='one'?metadata:{},provider:'codex'}}},
      async setMetadata(patch:Record<string,string|null>){assert.equal(id,'one');Object.assign(metadata,patch)},
      queue:{async list(){return queue}},
      async send(text:string){if(behavior.rejectSend) throw new Error('fixture');sent.push(text)},
      async reload(){
        behavior.reloadCount++
        if (behavior.failReload) throw new Error('failed')
        if(metadata[accountKey])await gateway.bind(id,metadata[accountKey])
        return {agent:{...state}}
      },
    })},
    workspaces:{ref:()=>({
      async refresh(){return {metadata:workspace}},
      async setMetadata(patch:Record<string,string|null>){Object.assign(workspace,patch)},
    })},
  } as unknown as PluginHandlerContext['paseo']
  async function invoke(name:string,input:unknown){return handlers.get(name)!(input,{paseo:api})}
  function failTurn(){
    controls.begin(binding,'turn')
    binding.turn=null
    binding.failure=a
    return controls.finish(api,binding,failed,'turn')
  }
  return {settings,root,directory,controls,gateway,binding,metadata,workspace,api,sent,queue,state,a,b,invoke,failTurn,behavior}
}

test('bulk switch skips untouched gateways, queues active sessions and honors cancellation',async t=>{
  const {controls,api,gateway,binding,metadata,a,b,invoke}=await scenario(t)
  controls.begin(binding,'x')
  binding.turn=a
  const migrated=await invoke(migrateRpc.name,{agents:['one','gateway','one'],choice:b})
  assert.deepEqual(migrated,{applied:[],queued:['one'],skipped:['gateway']})
  assert.equal(binding.turn,a)
  assert.equal(metadata[pendingKey],b)
  await controls.change(api,'one','cancel')
  await controls.finish(api,binding,{kind:'completed'},'x')
  assert.equal(metadata[accountKey],'auto')
  controls.begin(binding,'y')
  binding.turn=null
  await controls.change(api,'one',b)
  assert.equal(gateway.target(binding),null)
  await controls.finish(api,binding,{kind:'completed'},'y')
  assert.equal(metadata[accountKey],b)
  assert.equal(metadata[pendingKey],null)
  assert.equal(gateway.target(binding),b)
})

test('workspace default only overrides inherited choices and never changes the displayed account',async t=>{
  const {controls,settings,api,gateway,binding,workspace,a,b,invoke}=await scenario(t)
  await settings.update({displayId:a})
  await invoke(workspaceRpc.name,{workspaceId:'project',choice:b})
  assert.equal(workspace[workspaceKey],b)
  assert.equal(gateway.target(binding),null)
  await controls.change(api,'one','default')
  assert.equal(gateway.target(binding),b)
  assert.equal((await settings.read()).displayId,a)
  await invoke(workspaceRpc.name,{workspaceId:'project',choice:'default'})
  assert.equal(gateway.target(binding),a)
})

test('continuation is opt-in, requires an eligible replacement, and stops after one recovery',async t=>{
  const {failTurn,sent,binding,settings,queue,state,b}=await scenario(t)
  await failTurn()
  assert.equal(sent.length,0)
  await settings.update(p=>({workflow:{...p.workflow,resume:true}}))
  queue.items=['user-input']
  await failTurn()
  queue.items=[]
  state.pendingPermissions=[1]
  await failTurn()
  assert.equal(sent.length,0)
  state.pendingPermissions=[]
  await failTurn()
  assert.equal(binding.active,undefined)
  assert.equal(binding.resumeWith,b)
  assert.equal(sent.length,1)
  await failTurn()
  assert.equal(sent.length,1)
})

test('failed continuation leaves the actual account untouched and emits no speculative switch',async t=>{
  const {settings,behavior,binding,a,failTurn}=await scenario(t)
  await settings.update(p=>({workflow:{...p.workflow,resume:true}}))
  binding.active=a
  const events:string[]=[]
  binding.onRoute=e=>events.push(e.reason)
  behavior.rejectSend=true
  await failTurn()
  assert.equal(binding.active,a)
  assert.equal(binding.recovery,false)
  assert.equal(binding.resumeWith,undefined)
  assert.deepEqual(events,[])
})

test('only explicit one-session selection reopens a gateway; queue, pending approvals and active turns always block it',async t=>{
  const {gateway,metadata,queue,state,b,invoke,behavior}=await scenario(t)
  gateway.release('one')
  metadata[accountKey]=null
  const reopen=(choice:string)=>invoke(reopenSessionRpc.name,{agentId:'one',choice})
  state.activeTurn=true
  assert.deepEqual(await reopen(b),{status:'busy'})
  state.activeTurn=false
  state.pendingPermissions=[2]
  assert.deepEqual(await reopen(b),{status:'busy'})
  state.pendingPermissions=[]
  queue.items=['queued']
  assert.deepEqual(await reopen(b),{status:'busy'})
  assert.equal(behavior.reloadCount,0)
  assert.equal(metadata[accountKey],null)
  queue.items=[]
  assert.deepEqual(await reopen(b),{status:'applied'})
  assert.equal(gateway.forAgent('one')?.choice,b)
  assert.equal(metadata[accountKey],b)
  behavior.failReload=true
  assert.deepEqual(await reopen('gateway'),{status:'failed'})
  assert.equal(metadata[accountKey],b)
  assert.equal(gateway.forAgent('one')?.choice,b)
  behavior.failReload=false
  assert.deepEqual(await reopen('gateway'),{status:'applied'})
  assert.equal(gateway.forAgent('one'),undefined)
  assert.equal(metadata[accountKey],null)
})

test('completed, canceled, superseded and manually pinned turns never auto-resume',async t=>{
  const {settings,sent,controls,api,binding,a}=await scenario(t)
  await settings.update(p=>({workflow:{...p.workflow,resume:true}}))
  for(const kind of ['completed','canceled'] as const) {
    controls.begin(binding,'turn')
    binding.failure=a
    binding.turn=null
    await controls.finish(api,binding,kind==='completed'?{kind}:{kind,reason:'user'},'turn')
  }
  controls.begin(binding,'newer')
  binding.failure=a
  binding.turn=null
  await controls.finish(api,binding,failed,'old')
  binding.turn=a
  await controls.finish(api,binding,failed,'newer')
  assert.equal(sent.length,0)
})

test('theme and visibility survive restart independently of routing policy',async t=>{
  const {invoke,root}=await scenario(t)
  const current=settingsRpc.output.parse(await invoke(settingsRpc.name,{}))
  assert.equal(current.appearance.showRadar,false)
  assert.equal(current.appearance.showPresetCapture,false)
  await invoke(settingsRpc.name,{appearance:{...current.appearance,theme:'graphite',showSidebar:false,showRadar:true,showPresetCapture:true}})
  const next=await new Preferences(root).read()
  assert.equal(next.appearance.theme,'graphite')
  assert.equal(next.appearance.showSidebar,false)
  assert.equal(next.appearance.showRadar,true)
  assert.equal(next.appearance.showPresetCapture,true)
  assert.deepEqual(next.workflow,current.workflow)
  assert.equal(next.rotation,true)
})
