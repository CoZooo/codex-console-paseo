import type { PluginHandlerContext, PluginServerContext, PluginTurnOutcome } from '@getpaseo/plugin/server'
import type { RpcOutput } from '@getpaseo/plugin'
import { accountKey, pendingKey, workspaceKey, routeChoice, settingsRpc, workspaceRpc, rosterRpc, migrateRpc } from '../shared/controls.ts'
import { message } from './messages.ts'
import type { Binding, Gateway } from './gateway.ts'
import type { Preferences } from './preferences.ts'
import { isVisible, type Directory } from './routing.ts'
import { reopenSessionRpc } from '../shared/switching.ts'
import { systemProxy } from './proxy.ts'
import { sessionAccount } from './usage.ts'

type Api = PluginHandlerContext['paseo']
type Change = 'applied'|'queued'|'skipped'
export const choiceOf = (value: unknown) => typeof value !== 'string' || value === 'default' ? undefined : value === 'auto' ? null : value

export class Controls {
  private settings: Preferences
  private gateway: Gateway
  private directory: Directory
  private server: PluginServerContext
  private proxy:typeof systemProxy
  private pending = new Map<string,Promise<unknown>>()
  private closed = false
  private recovered = new Map<string,{since:number;until:number}>()
  private watch:ReturnType<typeof setInterval>

  constructor(server:PluginServerContext,settings:Preferences,gateway:Gateway,directory:Directory,proxy=systemProxy) {
    this.settings=settings
    this.gateway=gateway
    this.directory=directory
    this.server=server
    this.proxy=proxy
    this.watch=setInterval(()=>void this.monitor().catch(()=>{}),60000)
    this.watch.unref()
    server.handle(settingsRpc,async input=>{
      if(input.appearance || input.workflow) await settings.update(input)
      const prefs=await settings.read()
      this.directory.configure(prefs)
      return {appearance:prefs.appearance,workflow:prefs.workflow}
    })
    server.handle(rosterRpc,(_,ctx)=>this.roster(ctx.paseo))
    server.handle(reopenSessionRpc,({agentId,choice},{paseo})=>
      this.serialize(agentId,()=>this.reopen(paseo,agentId,choice)))
    server.handle(workspaceRpc,async ({workspaceId,choice},{paseo})=>{
      await this.validate(choice)
      const handle=paseo.workspaces.ref(workspaceId)
      if (!await handle.refresh()) throw new Error(message('missing'))
      await handle.setMetadata({[workspaceKey]:choice==='default'?null:choice})
      this.gateway.applyWorkspace(workspaceId,choiceOf(choice))
      return {ok:true}
    })
    server.handle(migrateRpc,async ({agents,choice},{paseo})=>{
      await this.validate(choice)
      const result:Record<Change,string[]>={applied:[],queued:[],skipped:[]}
      const ids=[...new Set(agents)]
      const process=async()=>{
        for (let id=ids.shift();id;id=ids.shift()) {
          const status=await this.change(paseo,id,choice).catch(()=>'skipped' as const)
          result[status].push(id)
        }
      }
      await Promise.all(Array.from({length:4},process))
      return result
    })
  }

  private async reopen(paseo:Api,id:string,choice:string):Promise<RpcOutput<typeof reopenSessionRpc>> {
    const ref=paseo.agents.ref(id)
    const restore=choice==='gateway'
    const idle=async()=>{
      const state=(await ref.refresh())?.agent
      if (!state || state.id!==id || state.provider!=='codex' || state.archivedAt || state.internal ||
          state.background || state.activeTurn || !['idle','error'].includes(state.status) ||
          state.pendingPermissions?.length || state.metadata?.[pendingKey] ||
          this.gateway.forAgent(id)?.turn!==undefined) return
      const queue=await ref.queue.list()
      return queue.held||queue.items.length ? undefined : state
    }
    if(!restore){
      if (!await this.proxy()) return {status:'unavailable'}
      await this.validate(choice)
    }
    const current=await idle()
    if(!current) return {status:'busy'}
    const before=current.metadata?.[accountKey]??null
    const after=restore?null:choice
    const rollback=async()=>{
      const latest=(await ref.refresh())?.agent
      if(latest && (latest.metadata?.[accountKey]??null)===after) await ref.setMetadata({[accountKey]:before})
    }
    await ref.setMetadata({[accountKey]:after})
    try {
      const latest=await idle()
      if (!latest || latest.lastUserMessageAt!==current.lastUserMessageAt || (latest.metadata?.[accountKey]??null)!==after) {
        await rollback()
        return {status:'busy'}
      }
      if (!restore && !(await this.settings.read()).enabled) {
        await rollback()
        return {status:'unavailable'}
      }
      const result=await ref.reload()
      if(!result || result.agent.status==='error') throw new Error(message('missing'))
      if(restore) this.gateway.release(id)
      else if (this.gateway.forAgent(id)?.choice!==choice) throw new Error(message('missing'))
      return {status:'applied'}
    } catch {
      await rollback().catch(()=>{})
      if (!restore && this.gateway.forAgent(id)?.choice===choice) this.gateway.release(id)
      return {status:'failed'}
    }
  }

  async workspace(paseo:Api,id:string|null) {
    if (!id) return
    const entry=await paseo.workspaces.ref(id).refresh()
    if (!entry) throw new Error(message('missing'))
    const selected=entry.metadata?.[workspaceKey]
    if (selected===undefined || selected===null) return
    return choiceOf(routeChoice.parse(selected))
  }

  private async validate(choice:string) {
    if (choice==='gateway' || choice==='cancel') return
    const prefs=await this.settings.read()
    if(!prefs.enabled) throw new Error(message('enableRouting'))
    if(choice==='auto'&&!prefs.rotation) throw new Error(message('choose'))
    if(choice==='default'||choice==='auto') return
    const {accounts}=await this.directory.snapshot()
    if (!accounts.some(a=>a.id===choice&&a.status==='ready')) throw new Error(message('missing'))
  }

  async roster(paseo:Api) {
    const {identities}=await this.directory.snapshot({includeHistory:false})
    const sessions:RpcOutput<typeof rosterRpc>['sessions']=[]
    const workspaces=new Map<string,RpcOutput<typeof rosterRpc>['workspaces'][number]>()
    let cursor:string|undefined
    const visited=new Set<string>()
    do {
      const result=await paseo.workspaces.list({page:{limit:150,cursor}})
      for (const w of result.entries) {
        const choice=routeChoice.safeParse(w.metadata?.[workspaceKey])
        workspaces.set(w.id,{id:w.id,title:w.title||w.name||w.workspaceDirectory,choice:choice.success?choice.data:'default'})
      }
      cursor=result.pageInfo?.hasMore ? result.pageInfo.nextCursor??undefined : undefined
      if (!cursor||visited.has(cursor)) break
      visited.add(cursor)
    } while (cursor)
    cursor=undefined
    visited.clear()
    do {
      const page:Awaited<ReturnType<Api['agents']['list']>>=await paseo.agents.list({page:{limit:150,cursor},filter:{includeArchived:false}})
      for(const {agent} of page.entries) {
        if(agent.provider!=='codex'||agent.archivedAt||agent.internal||agent.background) continue
        const b=this.gateway.forAgent(agent.id)
        const choice=routeChoice.safeParse(agent.metadata?.[accountKey])
        const pending=routeChoice.safeParse(agent.metadata?.[pendingKey])
        const selected=choice.success?choice.data:'gateway'
        const workspaceId=agent.workspaceId??null
        const w=workspaceId ? workspaces.get(workspaceId) : undefined
        const scoped=selected==='default' ? w?.choice??'default' : selected
        const thread=agent.runtimeInfo?.sessionId
        sessions.push({
          id:agent.id,title:agent.title||agent.id.slice(-8),workspaceId,workspace:w?.title||agent.cwd,
          threadId:thread && /^[\w.-]{1,100}$/.test(thread) ? thread : undefined,
          selected,pending:pending.success?pending.data:undefined,
          accountId:b?((b.turn!==undefined?b.turn:this.gateway.target(b))??b.active??null)
            :selected==='gateway'?sessionAccount(agent.model??undefined,identities)??null:choiceOf(scoped)??null,
          managed:!!b||selected!=='gateway',running:!!agent.activeTurn||agent.status==='running'||agent.status==='initializing',
        })
      }
      cursor=page.pageInfo?.hasMore ? page.pageInfo.nextCursor??undefined : undefined
      if(!cursor||visited.has(cursor)) break
      visited.add(cursor)
    }while(cursor)
    return {sessions,workspaces:[...workspaces.values()]}
  }

  private serialize<T>(id:string,action:()=>Promise<T>) {
    const next=(this.pending.get(id)??Promise.resolve()).catch(()=>{}).then(action)
    this.pending.set(id,next)
    return next.finally(()=>{if(this.pending.get(id)===next)this.pending.delete(id)})
  }

  change(paseo:Api,id:string,choice:string):Promise<Change> {
    return this.serialize<Change>(id,async()=>{
      const ref=paseo.agents.ref(id)
      const agent=(await ref.refresh())?.agent
      if (!agent || agent.provider!=='codex'||agent.archivedAt||agent.internal||agent.background) return 'skipped'
      const binding=this.gateway.forAgent(id)
      const current=routeChoice.safeParse(agent.metadata?.[accountKey])
      if (!binding&&(!current.success||current.data==='gateway')) return 'skipped'
      if(choice==='cancel'){
        if(!agent.metadata?.[pendingKey]) return 'skipped'
        await ref.setMetadata({[pendingKey]:null})
        return 'applied'
      }
      const parsed=routeChoice.parse(choice)
      const prefs=await this.settings.read()
      if(parsed!=='gateway'&&(!prefs.enabled||parsed==='auto'&&!prefs.rotation))return 'skipped'
      if(binding?.turn!==undefined || agent.activeTurn || agent.status==='running') {
        await ref.setMetadata({[pendingKey]:parsed})
        return 'queued'
      }
      await this.commit(paseo,id,parsed)
      return 'applied'
    })
  }

  private async commit(paseo:Api,id:string,choice:string) {
    const binding=this.gateway.forAgent(id)
    const scoped=choice==='default'&&binding ? await this.workspace(paseo,binding.workspaceId??null) : undefined
    await paseo.agents.ref(id).setMetadata({[accountKey]:choice==='gateway'?null:choice,[pendingKey]:null})
    if (choice==='gateway') this.gateway.release(id)
    else if (binding) {
      binding.choice=choiceOf(choice)
      binding.workspaceChoice=scoped
      binding.resumeWith=undefined
      binding.recovery=false
      binding.generation=(binding.generation??0)+1
    }
  }

  begin(b:Binding,turnId:string|null) {
    b.turnId=turnId
    b.generation=(b.generation??0)+1
    b.failure=undefined
  }

  finish(paseo:Api,b:Binding,outcome:PluginTurnOutcome,turnId:string|null) {
    if (b.turnId!==turnId) return
    const failure=b.failure
    const recovery=!!failure&&b.turn===null&&outcome.kind==='failed'&&!b.recovery
    const generation=b.generation
    b.turn=undefined
    b.turnId=undefined
    b.recovery=false
    b.resumeWith=undefined
    return this.serialize(b.agent,async()=>{
      const valid=()=>!this.closed&&this.gateway.forAgent(b.agent)===b&&generation===b.generation
      if(!valid()) return
      const ref=paseo.agents.ref(b.agent)
      const agent=(await ref.refresh())?.agent
      if (!valid()||!agent||agent.activeTurn||agent.archivedAt||agent.status==='running') return
      const queued=routeChoice.safeParse(agent.metadata?.[pendingKey])
      if(queued.success) {
        await this.commit(paseo,b.agent,queued.data)
        return
      }
      if (!recovery || !this.gateway.rotation || this.gateway.target(b)!==null || agent.pendingPermissions?.length) return
      const prefs=await this.settings.read()
      if (!prefs.enabled||!prefs.workflow.resume||!prefs.rotation) return
      const next=this.directory.candidates((await this.directory.snapshot()).accounts,undefined,false,b.model).find(a=>a.id!==failure)
      if (!next || !valid()) return
      const queue=await ref.queue.list()
      if (queue.held||queue.items.length) return
      const latest=(await ref.refresh())?.agent
      const config=await this.settings.read()
      if (!config.enabled||!config.rotation||!config.workflow.resume) return
      if(!latest||latest.lastUserMessageAt!==agent.lastUserMessageAt||latest.activeTurn||latest.pendingPermissions?.length||
        latest.archivedAt||latest.status==='closed'||latest.metadata?.[pendingKey]||
        !valid()||!this.gateway.rotation||this.gateway.target(b)!==null) return
      b.resumeWith=next.id
      b.recovery=true
      try { await ref.send(message('continue')) }
      catch {
        if (valid()) {
          b.resumeWith=undefined
          b.recovery=false
        }
      }
    }).catch(()=>{})
  }

  private async monitor() {
    const prefs=await this.settings.read()
    if(!prefs.workflow.notify||!prefs.enabled||this.closed) { this.recovered.clear();return }
    this.directory.configure(prefs)
    const {accounts}=await this.directory.snapshot()
    for(const account of accounts) {
      if(!isVisible(account)) {this.recovered.delete(account.id);continue}
      if (account.status==='limited') {
        const until=Math.max(account.cooldownUntil??0,...account.windows.filter(w=>w.used>=100).map(w=>w.resetAt??0))
        if (until) this.recovered.set(account.id,{since:this.recovered.get(account.id)?.since??Date.now(),until})
      } else if (this.recovered.has(account.id) && account.status==='ready') {
        const previous=this.recovered.get(account.id)!
        if(account.error || !account.windows.length || !account.updatedAt || account.updatedAt<=previous.since ||
          account.updatedAt<previous.until || !account.windows.every(w=>w.used<100)) continue
        this.recovered.delete(account.id)
        await this.server.notifications.send({key:'quota-'+account.id,title:message('restored'),
          body:account.note||account.label,open:{type:'screen',screenId:'console'}})
      }
    }
  }

  dispose(){this.closed=true;clearInterval(this.watch)}
}
