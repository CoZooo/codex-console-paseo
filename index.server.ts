import { message } from './server/messages.ts'
import { pricingKey, standard, standardPrice, validModel } from './shared/pricing.ts'
import { pricingRpc,resetPricingRpc } from './shared/contracts.ts'
import { calibrationRpc } from './shared/contracts.ts'
import { registerDevices } from './server/capacity/devices.ts'
import { readGatewayTimings } from './server/stats/timings.ts'
import type { PluginHandlerContext, PluginServerContext } from '@getpaseo/plugin/server'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { modelWindow, sessionAccount, usageSource } from './server/usage.ts'
import { dashboardRpc, enableRpc, excludeRpc, refreshRpc, rotationRpc, selectRpc, statsRpc } from './shared/contracts.ts'
import type { Dashboard } from './shared/types.ts'
import { displayRpc, editRpc, policyRpc, auditRpc, priceRpc } from './shared/contracts.ts'
import { Directory, hiddenAccountIds, isVisible, sidebarPin, shownAccount } from './server/routing.ts'
import { History } from './server/capacity/index.ts'
import { planKey } from './server/capacity/plans.ts'
import { Gateway } from './server/gateway.ts'
import { Preferences } from './server/preferences.ts'
import { ResetTracker } from './server/resets/index.ts'
import { registerRadar } from './server/radar/index.ts'
import { registerFingerprint } from './server/fingerprint/index.ts'
import { launch } from './server/launch.ts'
import { proxyHost, systemProxy } from './server/proxy.ts'
import { attributionDays, readStats, readAudit, windowFor, invalidateStats } from './server/stats/index.ts'
import { registerArtifacts } from './server/artifacts/index.ts'
import { registerTelemetry } from './server/stats/telemetry.ts'
import { appendRoute } from './server/timeline/index.ts'
import { Controls,choiceOf } from './server/controls.ts'
import { accountKey as key,pendingKey,routeChoice } from './shared/controls.ts'

export default function contribute(server: PluginServerContext) {
  const directory = new Directory()
  const history = new History()
  directory.history = history
  const settings = new Preferences()
  const gateway = new Gateway(directory)
  const controls = new Controls(server,settings,gateway,directory)
  const resets = new ResetTracker(server,settings,async()=>{
    directory.configure(await settings.read())
    return (await directory.snapshot({includeHistory:false})).accounts.filter(isVisible)
  })
  const stopResets = resets.register()
  const roots = [process.env.CODEX_HOME || join(homedir(),'.codex')]

  async function refresh(id?:string) {
    directory.configure(await settings.read())
    await directory.refresh(id)
    const readings = Object.fromEntries([...directory.readings].flatMap(([key,r]) => r.updatedAt && !r.error
      ? [[key,{windows:r.windows,updatedAt:r.updatedAt,plan:r.plan}]] : []))
    if (Object.keys(readings).length) await settings.update({readings})
  }

  let running = false
  const timer = setInterval(async () => {
    if (running) return
    running = true
    try {
      const prefs = await settings.read()
      if (prefs.refreshMode === 'manual' || !await systemProxy()) return
      directory.configure(prefs)
      if (prefs.refreshMode === 'all') await refresh()
      else {
        const {accounts} = await directory.snapshot()
        const shown = shownAccount(accounts,prefs.displayId)
        if (shown) await refresh(shown.id)
      }
    } catch {
      console.warn(message('autoFailed'))
    } finally { running = false }
  },15 * 60000)
  timer.unref()

  async function dashboard(context: PluginHandlerContext, agentId?:string, includeTrend=false, model?:string): Promise<Dashboard> {
    const handle = agentId ? context.paseo.agents.ref(agentId) : null
    const prefs = await settings.read()
    directory.configure(prefs)
    const [{accounts,identities,issues}, proxy, agent] = await Promise.all([
      directory.snapshot({includeTrend}), systemProxy(), handle?.refresh().then(r => r?.agent).catch(() => undefined),
    ])
    if (settings.invalid) issues.push('invalidSettings')
    const binding = agentId ? gateway.forAgent(agentId) : undefined
    const selected = agent ? choiceOf(agent.metadata?.[key]) : binding?.choice
    const threadId=agent?.runtimeInfo?.sessionId || undefined
    const nativeUsed=agent?.lastUsage?.contextWindowUsedTokens
    const nativeSize=agent?.lastUsage?.contextWindowMaxTokens
    const sessionModel=agentId ? model ?? agent?.model ?? undefined : undefined
    let sessionAccountId=agentId && !binding ? sessionAccount(sessionModel,identities) : undefined
    if (binding) {
      const choice=binding.turn!==undefined?binding.turn:gateway.target(binding)
      sessionAccountId=choice??binding.active
    } else if (threadId && !sessionAccountId) {
      const {entries,owner}=await windowFor(roots,{days:30},await history.attribution())
      const latest=entries.find(e=>e.session.threadId===threadId)?.buckets.at(-1)
      if (latest) sessionAccountId=sessionAccount(sessionModel??latest.model,identities,{model:latest.model,id:owner(latest)})
    }
    const visible = accounts.filter(isVisible)
    const hiddenAccounts = accounts.filter(a=>!isVisible(a))
    const hiddenIds = hiddenAccountIds(accounts,prefs)
    const hiddenSession = !!sessionAccountId && hiddenIds.has(sessionAccountId)
    return {
      defaultId:binding?.workspaceChoice===undefined ? prefs.defaultId : binding.workspaceChoice,
      enabled:prefs.enabled, rotation:prefs.rotation,
      accounts:visible, hiddenAccounts, hiddenIds:[...hiddenIds].sort(), issues, proxy:proxy ? proxyHost(proxy) : null,resetHint:await resets.hint(),
      displayId:sidebarPin(accounts,prefs.displayId), shownId:shownAccount(accounts,prefs.displayId)?.id,
      refreshMode:prefs.refreshMode,strategy:prefs.strategy,threshold:prefs.threshold,events:gateway.events,
      recommendedId:directory.candidates(accounts)[0]?.id,
      agentChoice:selected, activeId:binding?.active, managed:!!binding,
      pendingChoice:routeChoice.safeParse(agent?.metadata?.[pendingKey]).data,
      nativeContext:!!(agent?.lastUsage?.contextWindowMaxTokens && agent.lastUsage.contextWindowUsedTokens != null),
      nativeUsed:!hiddenSession && typeof nativeUsed==='number' && nativeUsed>=0 && Number.isSafeInteger(nativeUsed)?nativeUsed:undefined,
      nativeSize:!hiddenSession && typeof nativeSize==='number' && nativeSize>0 && Number.isSafeInteger(nativeSize)?nativeSize:undefined,
      threadId,sessionAccountId:visible.some(a=>a.id===sessionAccountId)?sessionAccountId:undefined,sessionModel,
      modelWindow:sessionModel?await modelWindow(sessionModel):undefined,
    }
  }

  server.handle(dashboardRpc, ({agentId,includeTrend,model}, context) => dashboard(context,agentId,includeTrend,model))
  server.handle(refreshRpc, async ({id, agentId}, context) => {
    if (!await systemProxy()) throw new Error(message('enableProxy'))
    await refresh(id)
    return dashboard(context,agentId)
  })
  server.handle(selectRpc, async ({id,agentId}, context) => {
    if (id !== null && !(agentId && (id === 'default' || id === 'gateway'))) {
      const {accounts} = await directory.snapshot()
      if (!accounts.some(a => a.id === id && a.status === 'ready')) throw new Error(message('missing'))
    }
    if (agentId) {
      if(await controls.change(context.paseo,agentId,id ?? 'auto')==='skipped') throw new Error(message('original'))
    } else {
      await settings.update({defaultId:id})
      gateway.defaultId = id
    }
    return dashboard(context,agentId)
  })
  server.handle(enableRpc, async ({enabled},context) => {
    if (enabled && !await systemProxy()) throw new Error(message('enableProxy'))
    await settings.update({enabled})
    if (!enabled) gateway.stop()
    return dashboard(context)
  })
  server.handle(rotationRpc, async ({rotation},context) => {
    if (rotation && !(await settings.read()).enabled) throw new Error(message('enableRouting'))
    await settings.update({rotation})
    gateway.rotation = (await settings.read()).rotation
    return dashboard(context)
  })
  server.handle(excludeRpc, async ({id,excluded},context) => {
    await settings.update(prefs => ({
      excluded:excluded ? [...new Set([...prefs.excluded,id])] : prefs.excluded.filter(value => value !== id),
    }))
    return dashboard(context)
  })
  server.handle(displayRpc, async ({id},context) => {
    directory.configure(await settings.read())
    if (id && shownAccount((await directory.snapshot()).accounts,id)?.id!==id) throw new Error(message('gone'))
    await settings.update({displayId:id})
    return dashboard(context)
  })
  server.handle(editRpc, async ({id,note,move,clearCooldown,visibility},context) => {
    directory.configure(await settings.read())
    const {accounts} = await directory.snapshot({includeHistory:false})
    const account = accounts.find(a=>a.id===id)
    if (!account) throw new Error(message('removed'))
    if (visibility) await settings.update(prefs => {
      const next = {...prefs.visibility}
      if (visibility==='auto') delete next[id]
      else next[id]=visibility
      const hide=!isVisible({...account,visibility:next[id]})
      return {visibility:next,...(hide && prefs.displayId===id ? {displayId:null} : {})}
    })
    if (clearCooldown) directory.clearCooldown(id)
    if (move || note !== undefined) await settings.update(prefs => {
      const notes = {...prefs.notes}
      if (note !== undefined) {
        if (note) notes[id] = note
        else delete notes[id]
      }
      const order = accounts.map(a=>a.id)
      const index = order.indexOf(id)
      if (move) {
        const next = index + (move==='up' ? -1 : 1)
        if (order[next]) [order[index],order[next]] = [order[next],order[index]]
      }
      return {notes,order}
    })
    return dashboard(context)
  })
  server.handle(policyRpc, async (patch,context) => {
    await settings.update(patch)
    return dashboard(context)
  })
  server.handle(pricingRpc,async () => {
    const prefs=await settings.read()
    const attribution=await usageAttribution(undefined,false,30,true)
    const stats=await windowFor(roots,{},attribution)
    const observed = [...stats.availableModels,...await history.models(attribution?.hidden)]
    const seen = new Set(observed.map(pricingKey))
    const names = new Map<string,Set<string>>()
    for(const name of [...Object.keys(standard),...observed,...Object.keys(prefs.prices)]) {
      const key=pricingKey(name)
      if (!key || key==='unknown' || key.length>256 || !validModel(key)) continue
      const aliases=names.get(key)??new Set<string>()
      if(name!==key) aliases.add(name)
      names.set(key,aliases)
    }
    return {models:[...names].map(([model,aliases])=>({
      model,aliases:[...aliases].sort(),seen:seen.has(model),standard:standardPrice(model),
      custom:prefs.prices[model],
    }))}
  })
  server.handle(calibrationRpc,async ({id,action})=>{
    const prefs=await settings.read()
    directory.configure(prefs)
    const existing=prefs.calibrations[id]
    if(action!=='clear') {
      if(!await systemProxy()) throw new Error(message('enableProxy'))
      const before=Date.now()
      await refresh(id)
      const reading=directory.readings.get(id)
      const window=reading?.windows.find(w=>w.minutes===10080)
      if(!reading?.updatedAt || reading.updatedAt<before || reading.error || !window?.resetAt || window.resetAt<=before)
        throw new Error(message('noLimits'))
      const resetAt=window.resetAt
      const at=reading.updatedAt
      const account=(await directory.snapshot()).accounts.find(a=>a.id===id)
      const plan=planKey(reading.plan ?? account?.plan)
      if(action==='finish' && (!existing || Math.abs(existing.resetAt-resetAt)>5000 || at<=existing.start ||
        existing.plan && planKey(existing.plan)!==plan || account?.weekly?.calibration?.start!==existing.start)) throw new Error(message('noLimits'))
      await settings.update(p=>({calibrations:{...p.calibrations,[id]:
        action==='start'?{start:at,resetAt,plan}:{start:existing.start,end:at,resetAt,plan}}}))
    } else {
      await settings.update(p=>{
        const calibrations={...p.calibrations}
        delete calibrations[id]
        return {calibrations}
      })
    }
    return {ok:true}
  })
  server.handle(resetPricingRpc, async () => {
    await settings.update({prices:{}})
    return {ok:true}
  })
  server.handle(priceRpc, async ({model,price}) => {
    const key=pricingKey(model)
    if (!validModel(key)) throw new Error(message('invalidModel'))
    await settings.update(prefs => {
      const prices = Object.fromEntries(Object.entries(prefs.prices).filter(([name])=>pricingKey(name)!==key))
      if (price) prices[key] = price
      return {prices}
    })
    return {ok:true}
  })
  async function usageAttribution(accountId?:string,weekly?:boolean,days?:number,includeModels=false) {
    const prefs=await settings.read()
    directory.configure(prefs)
    const {accounts,identities}=await directory.snapshot({includeHistory:false})
    const hidden=hiddenAccountIds(accounts,prefs)
    if (!accountId && !weekly && !hidden.size && !includeModels) return
    if (accounts.length) await history.apply(accounts,identities,prefs.prices,prefs.calibrations)
    if(!weekly && (days??30)>30 && identities.length) await history.backfill(identities,roots)
    const owners=await history.attribution()
    const resets = weekly ? new Map(accounts.flatMap(a=>a.weekly?.resetAt ? [[a.id,a.weekly.resetAt] as const] : [])) : undefined
    return {owners,resets,hidden}
  }
  server.handle(auditRpc, async input => readAudit(roots,input,(await settings.read()).prices,await usageAttribution(input.accountId,input.weekly,attributionDays(input))))
  server.handle(statsRpc, async ({threadId,...filters}) =>
    readStats(roots,threadId,filters,(await settings.read()).prices,await usageAttribution(filters.accountId,filters.weekly,attributionDays(filters)),await readGatewayTimings()))

  server.registerUsageSource(usageSource(directory,settings,async id=>{
    if (!await systemProxy()) throw new Error(message('enableProxy'))
    await refresh(id)
  }))

  const hooks = [
    registerFingerprint(server,directory,settings),
    registerRadar(server,settings),
    registerDevices(server,directory,history),
    registerArtifacts(server),
    registerTelemetry(server,usageAttribution,roots),
    server.addHook('agent.open.before', async ({request},{paseo}) => {
      if (request.provider !== 'codex' || request.purpose === 'history') return
      const current = routeChoice.safeParse(request.metadata[key])
      if (!current.success || current.data==='gateway') return
      const prefs = await settings.read()
      if (!prefs.enabled) return
      const deferred=routeChoice.safeParse(request.metadata[pendingKey])
      const selected=deferred.success ? deferred.data : current.data
      if (deferred.success) {
        // 打开会话时不能等待对自身元数据的写入。
        void paseo.agents.ref(request.agentId).setMetadata({
          [key]:selected==='gateway'?null:selected,[pendingKey]:null,
        }).catch(()=>{})
      }
      if (selected==='gateway') return
      const proxy = await systemProxy()
      if (!proxy) throw new Error(message('proxyPaused'))
      if (request.wrap) throw new Error(message('wrapper'))
      const workspaceChoice=selected==='default'?await controls.workspace(paseo,request.workspaceId):undefined
      if(selected==='default' && (workspaceChoice===undefined?prefs.defaultId:workspaceChoice)===null && !prefs.rotation) {
        throw new Error(message('choose'))
      }
      const lease = await gateway.bind(request.agentId,choiceOf(selected))
      const binding = gateway.forAgent(request.agentId)!
      binding.workspaceId = request.workspaceId
      binding.onRoute = event => void appendRoute(paseo,event)
      binding.workspaceChoice=workspaceChoice
      const latest = await settings.read()
      if (!latest.enabled) {
        gateway.release(request.agentId)
        return
      }
      gateway.defaultId = latest.defaultId
      gateway.rotation = latest.rotation
      directory.configure(latest)
      const {wrap,env} = launch(lease,proxy)
      return {...request, wrap, env:{...request.env,...env}}
    }),
    server.addHook('agent.turn.before', async ({agent,turnId},{paseo}) => {
      const binding = gateway.forAgent(agent.id)
      if (binding) {
        controls.begin(binding,turnId)
        if (binding.choice === undefined) binding.workspaceChoice=await controls.workspace(paseo,agent.workspaceId)
        binding.turn = gateway.target(binding)
        binding.sent = false
      }
    }),
    server.addHook('agent.turn.after', async ({agent,outcome,turnId},{paseo}) => {
      if (agent.provider==='codex' && !agent.parentAgentId) invalidateStats()
      const binding = gateway.forAgent(agent.id)
      if (binding) void controls.finish(paseo,binding,outcome,turnId)
    }),
    server.addHook('agent.close.after', async ({agent}) => gateway.release(agent.id)),
    server.addHook('agent.archive.after', async ({agent}) => gateway.release(agent.id)),
  ]
  return () => {
    clearInterval(timer)
    stopResets()
    controls.dispose()
    gateway.close()
    for (const remove of hooks) remove()
  }
}

