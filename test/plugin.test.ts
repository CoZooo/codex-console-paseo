import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { PluginServerContext } from '@getpaseo/plugin/server'
import contribute from '../index.server.ts'
import { auditRpc, dashboardRpc, displayRpc, editRpc, statsRpc } from '../shared/contracts.ts'
import { telemetryRpc } from '../shared/telemetry.ts'
import { Directory } from '../server/routing.ts'
import { History } from '../server/capacity/index.ts'
import { Preferences } from '../server/preferences.ts'
import { ResetTracker } from '../server/resets/index.ts'

test('visibility overrides survive a restart and do not edit the provider, account defaults or history',async t=>{
  const root=await mkdtemp(join(tmpdir(),'console-visibility-'))
  const file=join(root,'gateway.json')
  const env={CODEX_PLUS_STATE_DIR:root,CODEX_HOME:root,XDG_CONFIG_HOME:root,PASEO_HOME:root}
  const old={...process.env}
  Object.assign(process.env,env)
  t.after(()=>{for(const key of Object.keys(env)) {
    if(old[key]===undefined) delete process.env[key]
    else process.env[key]=old[key]
  }})
  const jwt='sample.'+Buffer.from(JSON.stringify({sub:'member'})).toString('base64url')+'.sample'
  const gateway={bindings:{codex:{poolExclude:['first']}},providers:['first','second'].map(id=>({
    enabled:true,relay:{id,relayMode:'official',authContents:JSON.stringify({tokens:{access_token:jwt,account_id:id}})}
  }))}
  await writeFile(file,JSON.stringify(gateway))
  const {accounts:[first,second]}=await new Directory().snapshot()
  await mkdir(join(root,'sessions'))
  const lines=[100,200,40].map((input,i)=>JSON.stringify({
    type:'token_usage_record',timestamp:new Date(Date.now()-3000+i).toISOString(),
    payload:{thread_id:'test',response_id:'r'+i,model:'sample',usage:{input_tokens:input,output_tokens:2}},
  }))
  await writeFile(join(root,'sessions','rollout-2026-12-29T01-00-00-test.jsonl'),lines.join('\n'))
  t.mock.method(History.prototype,'attribution',async()=>new Map([first,second].map((a,i)=>[
    createHash('sha256').update('r'+i).digest('hex'),a.id,
  ])))
  const prefs=new Preferences()
  await prefs.update({defaultId:second.id,rotation:true,enabled:true,excluded:[first.id],displayId:second.id})
  t.mock.method(ResetTracker.prototype,'register',()=>()=>{})
  let discovered=[first.id,second.id]
  t.mock.method(History.prototype,'apply',async(_accounts:unknown,ids:{id:string}[])=>{
    assert.deepEqual(ids.map(row=>row.id),discovered)
  })
  const handlers=new Map<string,(input:unknown,ctx:unknown)=>Promise<unknown>>()
  const close=contribute({
    addHook:()=>()=>{},registerUsageSource(){},
    handle({name}:{name:string},handler:(input:unknown,ctx:unknown)=>Promise<unknown>){handlers.set(name,handler)},
  } as unknown as PluginServerContext)
  t.after(close)
  const read=async(name:string,input:unknown)=>dashboardRpc.output.parse(await handlers.get(name)!(input,{}))
  const edit=(id:string,visibility:string)=>read(editRpc.name,editRpc.input.parse({id,visibility}))
  const usage=async (expected:number,expectedCalls:number)=>{
    const stats=statsRpc.output.parse(await handlers.get(statsRpc.name)!({days:7},{}))
    const audit=auditRpc.output.parse(await handlers.get(auditRpc.name)!({threadId:'test'},{}))
    const detail=telemetryRpc.output.parse(await handlers.get(telemetryRpc.name)!({threadId:'test'},{}))
    const unknown=statsRpc.output.parse(await handlers.get(statsRpc.name)!({accountId:'unknown'},{}))
    assert.equal(stats.input,expected)
    assert.equal(unknown.input,40)
    assert.equal(audit.total,expectedCalls)
    assert.equal(detail.summary?.input,expected)
  }
  await usage(240,2)
  const initial=await read(dashboardRpc.name,{})
  assert.deepEqual(initial.accounts.map(a=>a.id),[second.id])
  assert.equal(initial.hiddenAccounts?.[0].id,first.id)
  const empty=await edit(second.id,'hide')
  await usage(40,1)
  assert.deepEqual(empty.accounts,[])
  assert.equal(empty.shownId,undefined)
  assert.equal(empty.displayId,null)
  assert.equal(empty.recommendedId,second.id)
  await assert.rejects(read(displayRpc.name,{id:second.id}))
  assert.equal((await edit(first.id,'show')).shownId,first.id)
  await usage(140,2)
  const saved=await new Preferences().read()
  assert.deepEqual(saved.visibility,{[first.id]:'show',[second.id]:'hide'})
  assert.equal(saved.defaultId,second.id)
  assert.equal(saved.rotation,true)
  assert.deepEqual(saved.excluded,[first.id])
  await writeFile(file,JSON.stringify({...gateway,providers:gateway.providers.slice(0,1)}))
  discovered=[first.id]
  assert.deepEqual((await read(dashboardRpc.name,{})).hiddenIds,[second.id])
  await usage(140,2)
  await writeFile(file,JSON.stringify(gateway))
  discovered=[first.id,second.id]
  assert.equal((await edit(first.id,'auto')).accounts.length,0)
  assert.equal((await edit(second.id,'auto')).shownId,second.id)
  await usage(240,2)
  assert.deepEqual((await edit(first.id,'show')).hiddenIds,[])
  await usage(340,3)
  await edit(first.id,'auto')
  assert.deepEqual((await new Preferences().read()).visibility,{})
  assert.equal(await readFile(file,'utf8'),JSON.stringify(gateway))
})

test('gateway sessions retain their launch settings and usage when independent routing is on or off', async t => {
  t.mock.method(ResetTracker.prototype,'register',()=>()=>{})
  const root = await mkdtemp(join(tmpdir(),'console-gateways-'))
  const home = join(root,'codex')
  const plus = join(root,'plus')
  const magpie = join(root,'magpie')
  const routeDir = join(root,'plugin-data','codex-console')
  const paths = [join(home,'config.toml'),join(plus,'gateway.json'),join(magpie,'providers.json')]
  const values = ['model_provider = "magpie"', '{"providers":[]}', '{"providers":[]}']
  for (const folder of [home,plus,magpie]) await mkdir(folder)
  for (const [i,path] of paths.entries()) await writeFile(path,values[i])
  const env = {PASEO_HOME:root,CODEX_HOME:home,CODEX_PLUS_STATE_DIR:plus,XDG_CONFIG_HOME:root}
  const previous = {...process.env}
  Object.assign(process.env,env)
  t.after(() => {
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    }
  })
  const settings = new Preferences(routeDir)
  assert.equal((await settings.read()).enabled,false)
  assert.equal((await settings.read()).rotation,false)
  assert.equal((await settings.read()).displayId,null)
  assert.equal((await settings.read()).refreshMode,'manual')
  for (const enabled of [false,true,false]) {
    await settings.update({enabled,rotation:true})
    const registry = new Map<string,(payload:unknown,ctx?:unknown) => Promise<unknown>>()
    const close = contribute({
      addHook(name:string,fn:(payload:unknown)=>Promise<unknown>) { registry.set(name,fn);return () => registry.delete(name) },
      handle({name}:{name:string},fn:(payload:unknown)=>Promise<unknown>) { registry.set(name,fn) },
      registerUsageSource() {},
    } as unknown as PluginServerContext)
    try {
      for (const provider of ['magpie','CodexPlusPlus']) {
        const request = {agentId:provider, provider:'codex', purpose:'interactive',
          env:{OPENAI_BASE_URL:'http://127.0.0.1:12345/v1',OPENAI_API_KEY:'synthetic'},
          metadata:{},wrap:['/fixture/gateway']}
        const before = structuredClone(request)
        assert.equal(await registry.get('agent.open.before')!({request},{}),undefined)
        assert.deepEqual(request,before)
        const agent = {provider:'codex',runtimeInfo:{sessionId:'existing-thread'},metadata:{},
          lastUsage:{contextWindowUsedTokens:1200,contextWindowMaxTokens:2400}}
        const context = {paseo:{agents:{ref:()=>({refresh:async()=>({agent})})}}}
        const data = dashboardRpc.output.parse(await registry.get(dashboardRpc.name)!({agentId:provider},context))
        assert.equal(data.managed,false)
        assert.equal(data.threadId,'existing-thread')
        assert.equal(data.nativeUsed,1200)
        assert.equal(data.nativeSize,2400)
        assert.equal(data.rotation,enabled)
        assert.equal(data.enabled,enabled)
      }
    } finally { close() }
  }
  for (const [i,path] of paths.entries()) assert.equal(await readFile(path,'utf8'),values[i])
})
