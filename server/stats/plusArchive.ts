import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { Identity } from '../../shared/types.ts'
import { object, rows, str, subscription, type Json } from '../accounts/auth.ts'
import type { readResponseIndex } from './index.ts'
import { localDay } from './rollout.ts'
import { ceilings } from './relayHistory.ts'
import { observations } from '../capacity/plus.ts'
import type { Point } from '../capacity/types.ts'

type Index = Awaited<ReturnType<typeof readResponseIndex>>
const day = 86_400_000

async function text(path:string) {
  const file = await open(path,constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const stat=await file.stat()
    if (!stat.isFile() || stat.size>32*1024*1024) throw new Error('archive-size')
    return await file.readFile('utf8')
  } finally { await file.close() }
}

function parse(raw:unknown) {
  if (typeof raw==='string') {
    try {return object(JSON.parse(raw))} catch {}
  }
  return {}
}

function oldOwners(identities:Identity[],settings:Json,scopes:Map<string,string>) {
  const matches=new Map<string,string>()
  for(const relay of rows(settings.relayProfiles)) {
    if (relay.relayMode!=='official'||relay.protocol!=='responses'||relay.officialMixApiKey||
       relay.noAuth||relay.officialAccountRef||relay.apiKey||rows(relay.apiKeys).length||rows(relay.accounts).length) continue
    const record=subscription(parse(relay.authContents),'codex-plus','archive')
    if(!record?.chatgptUserId||!record.workspaceId||!record.email||!record.plan||record.disabled) continue
    // 改邮箱可能连带改变 sub。旧登录只提供历史身份，不能作为可用凭据。
    const owners=identities.filter(i=>i.credentials.some(c=>c.kind==='chatgpt'&&!c.disabled&&
      c.chatgptUserId===record.chatgptUserId&&c.workspaceId===record.workspaceId))
    const label=('ChatGPT '+record.plan+' · '+record.email).toLowerCase()
    const owner=owners.length===1 ? owners[0].id : ''
    if (record.scope && owner) {
      const prior=scopes.get(record.scope)
      scopes.set(record.scope,prior===undefined||prior===owner?owner:'')
    }
    matches.set(label,matches.has(label)&&matches.get(label)!==owner ? '' : owner)
  }
  return matches
}

function dailyRoutes(usage:Json, owners:Map<string,string>) {
  const allowed=new Set<string>()
  const labels=new Map<string,string>()
  for(const [date,records] of Object.entries(object(usage.days))) {
    for(const row of rows(records)) {
      const id=str(row.providerId), label=str(row.provider)?.toLowerCase()
      if(row.agent!=='codex'||!id||!label) continue
      const key=JSON.stringify([date,id])
      labels.set(key,labels.has(key)&&labels.get(key)!==label ? '' : label)
      if(!owners.get(label)||!str(row.model)||Number(row.tokenMeteredCalls)<1||!Number.isSafeInteger(row.tokenMeteredCalls)) continue
      allowed.add(JSON.stringify([date,id,label,row.model]))
    }
  }
  return (date:string,relay:string,label:string,model:string)=>
    labels.get(JSON.stringify([date,relay]))===label && allowed.has(JSON.stringify([date,relay,label,model]))
}

async function files(root:string) {
  const dir=join(root,'usage-history')
  if(!(await lstat(dir)).isDirectory()) return []
  const entries=await readdir(dir,{withFileTypes:true})
  const folders=entries.filter(e=>e.isDirectory()&&/^[\w.-]{1,128}$/.test(e.name))
  const paths=await Promise.all(folders.map(async e=>{
    const path=join(dir,e.name,'usage-provider-cache.sqlite')
    return (await lstat(path).catch(()=>null))?.isFile()?path:null
  }))
  return paths.filter((path):path is string=>!!path)
}

export async function plusArchive(identities:Identity[],actual:Index,now:number,
  root=process.env.CODEX_PLUS_STATE_DIR||join(homedir(),'.codex-session-delete'),
  historic?:{points:Point[]; days:Map<string,string>}):Promise<Map<string,string>> {
  const result=new Map<string,string>()
  const sqlite=process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite') | undefined
  if(!sqlite||!actual.size||!identities.length) return result
  const pointer=root===join(homedir(),'.codex-session-delete')&&!process.env.CODEX_PLUS_STATE_DIR
    ? (await text(join(homedir(),'settings.path')).catch(()=>'')).trim() : ''
  const [settings,usage,paths]=await Promise.all([
    text(isAbsolute(pointer)?pointer:join(root,'settings.json')).then(parse).catch(()=>({})),
    text(join(root,'gateway-usage.json')).then(parse).catch(()=>({})),files(root).catch(()=>[]),
  ])
  const scopes=new Map<string,string>()
  const owners=oldOwners(identities,settings,scopes)
  if(!owners.size) return result
  if(historic) {
    try {
      historic.points.push(...observations(root,scopes,now).filter(p=>p.minutes===10080))
    } catch {}
    const totals=new Map<string,{calls:number;input:number;cached:number;output:number}>()
    for(const r of actual.values()) {
      if(!r || r.at>now)continue
      const key=JSON.stringify([localDay(r.at),r.model])
      const sum=totals.get(key)??{calls:0,input:0,cached:0,output:0}
      sum.calls++;sum.input+=r.input;sum.cached+=r.cached;sum.output+=r.output
      totals.set(key,sum)
    }
    for(const [date,entries] of Object.entries(object(object(usage).days))){
      const labels=new Map<string,string>()
      for(const row of rows(entries)){
        if(row.agent!=='codex'||!str(row.model)||!Number(row.tokenMeteredCalls))continue
        const key=JSON.stringify([date,row.model])
        const prev=labels.get(key)
        const signature=JSON.stringify([row.providerId,row.provider])
        labels.set(key,prev===undefined||prev===signature?signature:'')
      }
      for(const [key,signature] of labels) {
        if(!signature)continue
        const [route,label]=JSON.parse(signature)
        const id=owners.get(str(label)?.toLowerCase()??'')
        if(!id||!route)continue
        const model=JSON.parse(key)[1]
        const cap=ceilings(entries,route,label)?.get(model)
        if(!cap)continue
        const sum=totals.get(key)
        if(!sum)continue
        const {calls,input,cached,output}=sum
        if(calls&&calls<=cap.calls&&calls<=cap.metered&&input<=cap.input&&cached<=cap.cached&&
          output<=cap.output&&input-cached<=cap.input-cap.cached)historic.days.set(key,id)
      }
    }
  }
  const ambiguous=new Set<string>()
  const trusted=dailyRoutes(usage,owners)
  let from=now
  for (const row of actual.values()) if(row) from=Math.min(from,row.at)
  for(const path of paths) {
    let db:import('node:sqlite').DatabaseSync|undefined
    try {
      db=new sqlite.DatabaseSync(path,{readOnly:true})
      const query=db.prepare(`SELECT r.data AS request,e.data AS extra FROM completed_proxy_requests r
        JOIN completed_proxy_request_extra e ON e.id=r.id WHERE r.at BETWEEN ? AND ?`)
      for(const row of query.iterate(Math.max(now-365*day,from-60000),now)) {
        const extra=parse(row.extra),response=str(extra.final_response_id)
        if(!response)continue
        const native=actual.get(response)
        if(!native||native.at>now)continue
        const r=parse(row.request), u=object(r.usage)
        const model=str(r.upstreamModel)??str(r.model)
        const label=str(r.relayName)?.toLowerCase(),relay=str(r.relayId)
        const at=r.timestampMs
        if(r.success!==true||typeof r.statusCode!=='number'||r.statusCode<200||r.statusCode>=300)continue
        const key=createHash('sha256').update(response).digest('hex')
        const owner=label&&owners.get(label)
        const valid=owner&&model&&relay&&typeof at==='number'&&Math.abs(native.at-at)<=60000&&at<=now&&
          trusted(localDay(at),relay,label,model)&&r.threadId===native.threadId&&
          (native.model===model||native.model===r.model)&&u.inputTokens===native.input&&u.outputTokens===native.output&&
          extra.cached_tokens_known===true&&extra.cached_tokens===native.cached&&u.cachedTokens===native.cached&&
          (!result.has(key)||result.get(key)===owner)
        if(valid) result.set(key,ambiguous.has(key)?'':owner)
        else {
          ambiguous.add(key)
          if(owner||result.has(key))result.set(key,'')
        }
      }
    } catch {continue} finally {db?.close()}
  }
  return result
}
