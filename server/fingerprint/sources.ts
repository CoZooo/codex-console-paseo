import {constants} from 'node:fs'
import {open} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join,isAbsolute} from 'node:path'
import {randomUUID} from 'node:crypto'
import type {IncomingMessage} from 'node:http'
import {fingerprintEfforts, fingerprintModel, type Effort, type Source, type Target} from '../../shared/fingerprint.ts'
import {validModel} from '../../shared/pricing.ts'
import {sourceNames} from '../../shared/identity.ts'
import type {Account,Identity} from '../../shared/types.ts'
import {planName} from '../messages.ts'
import {object,rows,str,type Json} from '../accounts/auth.ts'
import {opaqueId} from '../accounts/identity.ts'
import {authHeaders} from '../quota.ts'
import {isVisible,type Directory} from '../routing.ts'
import {localGateway,systemProxy,viaProxy,readBody,type Proxy} from '../proxy.ts'
import {makeBody,type Protocol} from './sample.ts'

export type Sender={
  protocol:Protocol
  send:(prompt:string,effort:Effort,signal:AbortSignal)=>Promise<IncomingMessage>
}
export type Catalog={sources:Source[];resolve:(target:Target)=>Sender|undefined}

type Gateway={port:number;prefix:string;kind:'codex-plus'|'magpie';key?:string}

async function read(path:string) {
  const f=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const info=await f.stat()
    if (!info.isFile() || info.size>16*1024*1024) throw Error('unavailable')
    return object(JSON.parse(await f.readFile('utf8')))
  } finally {await f.close()}
}

async function gateway(kind:Gateway['kind']):Promise<Gateway|undefined> {
  if (kind==='magpie') {
    const xdg=process.env.XDG_CONFIG_HOME
    const path=join(xdg && isAbsolute(xdg)?xdg:join(homedir(),'.config'),'magpie','gateway.json')
    const addr=str((await read(path)).addr)
    const port=addr?.match(/^(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1?\]):(\d{1,5})$/)?.[1]
    if (port) return {port:Number(port),kind,prefix:'/v1'}
    return
  }
  const root=process.env.CODEX_PLUS_STATE_DIR||join(homedir(),'.codex-session-delete')
  const [status,config]=await Promise.all([read(join(root,'latest-status.json')),read(join(root,'gateway.json'))])
  const binding=object(object(config.bindings).codex)
  if (binding.enabled!==true || typeof status.helper_port!=='number') return
  const key=str(binding.token)
  if (!key) return
  return {port:status.helper_port,kind,prefix:'/gw/codex/v1',key}
}

async function requireProxy() {
  const proxy=await systemProxy()
  if (!proxy) throw Error('proxy')
  return proxy
}

function local(g:Gateway,proxy:Proxy,path:string,signal:AbortSignal,headers:Record<string,string>,body?:Buffer) {
  if (g.key) headers.Authorization='Bearer '+g.key
  return localGateway(proxy,g.port,g.prefix+path,headers,signal,body)
}

async function listing(g:Gateway,proxy:Proxy,path:string,signal:AbortSignal) {
  const response=await local(g,proxy,path,signal,g.kind==='magpie'?
    {'X-Magpie-Drawers':'1','User-Agent':'magpie'}:{'User-Agent':'Codex-Console'})
  if (response.statusCode!==200) {
    response.destroy()
    throw Error(response.statusCode===401||response.statusCode===403?'auth':'unavailable')
  }
  const body=await readBody(response,4*1024*1024)
  return rows(object(JSON.parse(body.toString('utf8'))).data)
}

export function protocols(items:Json[],kind:Gateway['kind']) {
  const available=new Map<string,Protocol>()
  for (const m of items) {
    const id=str(m.id)
    if (!id || !validModel(id) || !fingerprintModel.safeParse(id).success || id.includes('..') ||
        Array.isArray(m.magpie_cards) || id.startsWith('group/') || m.kind==='image' ||
        /^(embedding|image|audio)(_|$)/.test(str(m.type)??'')) continue
    const outputs=object(m.modalities).output
    if (Array.isArray(outputs) && outputs.length && !outputs.includes('text')) continue
    const endpoints=(Array.isArray(m.native_endpoints)?m.native_endpoints:[]).filter((v):v is string=>typeof v==='string')
    if (endpoints.length && endpoints.every(s=>/\/(images|embeddings|audio)\b/.test(s))) continue
    available.set(id,kind==='codex-plus' || endpoints.some(s=>s.includes('responses')) ? 'responses':
      endpoints.some(s=>/chat[_/]completions/.test(s))?'chat_completions':
      endpoints.some(s=>s.includes('messages'))?'messages':'chat_completions')
    if (available.size===2048) break
  }
  return available
}

function gatewaySender(g:Gateway,protocol:Protocol,model:string,pin?:string):Sender {
  return {protocol,async send(prompt,effort,signal) {
    const proxy=await requireProxy()
    const current=await gateway(g.kind)
    if (!current || current.port!==g.port) throw Error('unavailable')
    const headers:Record<string,string>={'Content-Type':'application/json',Accept:'text/event-stream','User-Agent':'Codex-Console'}
    if (current.kind==='magpie') {
      headers['X-Magpie-Session']=randomUUID()
      if (pin) headers['X-Magpie-Account']=/^[\x20-\x7e]+$/.test(pin)?pin:encodeURIComponent(pin)
    }
    if (protocol==='messages') headers['anthropic-version']='2023-06-01'
    const endpoint=protocol==='chat_completions'?'/chat/completions':'/'+protocol
    return local(current,proxy,endpoint,signal,headers,Buffer.from(JSON.stringify(makeBody(protocol,model,prompt,effort,false))))
  }}
}

type Entry={source:Source;connect:(model:string)=>Sender|undefined}

export function catalogEfforts(items:Json[],fallback:Json[]=[]) {
  const levels=new Map<string,Effort[]>()
  // 同名模型可能走不同线路，目录缺少档位时只按完整模型 ID 补齐。
  for (const item of [...fallback,...items]) {
    const id=str(item.slug)??str(item.id)
    const values=item.supported_reasoning_levels??item.reasoning_levels
    if (!id || !Array.isArray(values)) continue
    const keys=new Set(values.map(v=>(str(v)??str(object(v).effort))?.toLowerCase()))
    levels.set(id,fingerprintEfforts.filter(v=>v!=='default'&&keys.has(v)))
  }
  return (models:string[])=>Object.fromEntries(models.filter(m=>levels.has(m)).map(m=>[m,levels.get(m)!]))
}

const modelRoot=()=>process.env.CODEX_HOME||join(homedir(),'.codex')

async function entries(kind:Gateway['kind'],signal:AbortSignal,localModels:Json[]=[]):Promise<Entry[]> {
  const g=await gateway(kind).catch(()=>undefined)
  if (!g) return []
  const name=sourceNames[kind]
  try {
    const proxy=await requireProxy()
    const deadline=AbortSignal.any([signal,AbortSignal.timeout(6500)])
    const [items,pins]=await Promise.all([
      listing(g,proxy,'/models',deadline),
      kind==='magpie'?listing(g,proxy,'/magpie/quotas?kept=1',deadline).catch(()=>[]):[],
    ])
    const choices=protocols(items,kind)
    const efforts=catalogEfforts(items,localModels)
    const result:Entry[]=[]
    const add=(id:string,label:string,models:string[],pin?:string)=>{
      const allowed=new Set(models)
      result.push({source:{kind,id,name:label,models,efforts:efforts(models)},connect:model=>{
        const protocol=choices.get(model)
        if (allowed.has(model)&&protocol) return gatewaySender(g,protocol,model,pin)
      }})
    }
    add(kind,name,[...choices.keys()])
    for (const record of pins) {
      const user=str(record.user), provider=str(record.provider)
      if (!user || !provider || user.length>256 || (record.kind && record.kind!=='subscription')) continue
      const models=[...choices.keys()].filter(s=>s.startsWith(provider+'/'))
      const id=opaqueId('magpie',provider,user)
      if (models.length && !result.some(v=>v.source.id===id)) add(id,name+' · '+(str(record.alias)??user),models,user)
      if (result.length>=50) break
    }
    return result
  } catch (e) {
    const error=e instanceof Error && (e.message==='proxy'||e.message==='auth')?e.message:'unavailable'
    return [{source:{kind,name,id:kind,models:[],error},connect:()=>undefined}]
  }
}

export function subscriptionSources(visible:Account[],identities:Identity[],native:Json[],routes:Source[]) {
  const models=new Set<string>()
  for (const item of native) {
    const slug=str(item.slug)
    if (slug && item.visibility!=='hide' && validModel(slug) && fingerprintModel.safeParse(slug).success &&
        !slug.includes('/') && !slug.includes('..')) models.add(slug)
  }
  const base=catalogEfforts(native)([...models])
  const owners=new Map<string,string|null>()
  const claim=(key:string,id:string)=>owners.set(key,owners.has(key)&&owners.get(key)!==id?null:id)
  for (const {id,credentials} of identities) for (const c of credentials) {
    if (c.kind!=='chatgpt'||c.disabled||c.poolExcluded) continue
    if (c.source==='codex-plus') for (const route of c.gatewayIds??[]) {
      claim('codex-plus:'+route,id)
      if (route.includes('~')) claim('codex-plus:'+route.split('~')[0],id)
    }
    if (c.source==='magpie' && c.fingerprintPin) claim('magpie:'+c.fingerprintPin,id)
  }
  const result:Source[]=[]
  for (const a of visible) {
    if (a.kind!=='chatgpt'||!['ready','limited'].includes(a.status)) continue
    const accountModels=new Set(models)
    const matched=new Map<string,Effort[]>()
    // 只采用能唯一匹配到此订阅的官方线路，同名模型不能跨账号借用档位。
    for (const route of routes) {
      if (route.kind==='subscription'||!a.sources.includes(route.kind)) continue
      for (const slug of route.models) {
        const [prefix,model,extra]=slug.split('/')
        if (!prefix || !model || extra!==undefined) continue
        const key=route.kind+':'+(route.kind==='codex-plus'?prefix:route.id)
        if (owners.get(key)!==a.id || (route.kind==='magpie'&&prefix!=='codex') ||
            !/^(?:gpt-|o\d|codex-)/i.test(model) || !validModel(model) || model.includes('..') ||
            !fingerprintModel.safeParse(model).success) continue
        accountModels.add(model)
        const levels=route.efforts?.[slug]
        if (!levels) continue
        const previous=matched.get(model)
        matched.set(model,previous?previous.filter(level=>levels.includes(level)):levels)
      }
    }
    const label=a.note??a.label
    const suffix=visible.some(o=>o.id!==a.id&&(o.note??o.label)===label)?' · '+(a.workspace||a.id.slice(-6)):''
    const name=[a.sources.map(s=>sourceNames[s]).join(' / '),planName(a.plan),label+suffix].filter(Boolean).join(' · ')
    result.push({kind:'subscription',id:a.id,name,models:[...accountModels].sort(),efforts:{...base,...Object.fromEntries(matched)}})
  }
  return result
}

export async function catalog(directory:Directory,signal:AbortSignal):Promise<Catalog> {
  const local=read(join(modelRoot(),'model-catalogs','codex-plus-gateway.json')).then(data=>rows(data.models)).catch(()=>[])
  const [plus,magpie,snapshot,native,localModels]=await Promise.all([local.then(data=>entries('codex-plus',signal,data)),entries('magpie',signal),
    directory.snapshot({includeHistory:false}),
    read(join(modelRoot(),'models_cache.json')).catch(()=>({models:[]})),local])
  const visible = snapshot.accounts.filter(isVisible)
  const hiddenPins = new Set<string>()
  const visiblePins = new Set<string>()
  for (const identity of snapshot.identities) {
    const pins = visible.some(a=>a.id===identity.id) ? visiblePins : hiddenPins
    for (const login of identity.credentials) if (login.fingerprintPin) pins.add(login.fingerprintPin)
  }
  const items=[...plus,...magpie.filter(({source})=>!hiddenPins.has(source.id)||visiblePins.has(source.id))]
  const routes=items.map(i=>i.source)
  if ((!plus.length || plus[0].source.error) && localModels.length) {
    const models=localModels.flatMap(m=>{
      const slug=str(m.slug)
      return slug && m.visibility!=='hide' && validModel(slug) && !slug.includes('..') ? [slug] : []
    })
    routes.push({id:'codex-plus',name:sourceNames['codex-plus'],kind:'codex-plus',models,efforts:catalogEfforts(localModels)(models)})
  }
  for (const source of subscriptionSources(visible,snapshot.identities,rows(native.models),routes)) {
    items.push({
      source,
      connect:model=>{
        if (!validModel(model)||model.includes('/')||model.includes('..')) return
        return {protocol:'responses',async send(prompt,effort,signal){
          const proxy=await requireProxy()
          const {identities}=await directory.snapshot({includeHistory:false})
          const account=identities.find(i=>i.id===source.id)
          const grant=account && directory.grants(account).find(c=>c.kind==='chatgpt')
          if (!grant) throw Error('auth')
          const body=Buffer.from(JSON.stringify(makeBody('responses',model,prompt,effort,true)))
          return viaProxy({host:'chatgpt.com',path:'/backend-api/codex/responses',signal,body,headers:{
            ...authHeaders(grant),'Content-Type':'application/json',Accept:'text/event-stream',
            originator:'codex_cli_rs','User-Agent':'Codex-Console',
          }},async()=>proxy)
        }}
      },
    })
  }
  return {sources:items.map(i=>i.source),resolve:({account,model})=>items.find(i=>i.source.id===account)?.connect(model)}
}
