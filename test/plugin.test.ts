import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { PluginServerContext } from '@getpaseo/plugin/server'
import contribute from '../index.server.ts'
import { dashboardRpc } from '../shared/contracts.ts'
import { Preferences } from '../server/preferences.ts'
import { ResetTracker } from '../server/resets/index.ts'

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
