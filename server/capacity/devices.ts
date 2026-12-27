import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import type { DatabaseSync } from 'node:sqlite'
import type { PluginServerContext } from '@getpaseo/plugin/server'
import type { RpcOutput } from '@getpaseo/plugin'
import { z } from 'zod'
import { devicesRpc, packageLimit, type DeviceStatus } from '../../shared/devices.ts'
import { pricingKey } from '../../shared/pricing.ts'
import { dataRoot } from '../preferences.ts'
import type { Directory } from '../routing.ts'
import type { History } from './index.ts'
import type { Evidence, Usage } from './types.ts'
import { planKey } from './plans.ts'

const week = 7*86400000
const tolerance = 5000
const chunkSize = 1600
const maxStored = 150_000
const marker = 'CCW1'
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const unsigned = z.number().int().nonnegative()
const tokens = unsigned.max(50_000_000)
const planName = z.string().regex(/^[a-z0-9_-]{1,48}$/)
const modelKey = z.string().regex(/^(?:unknown|(?:gpt-|codex-|o\d)[a-z0-9.-]{1,90})$/)
const schema = z.strictObject({
  id:digest, resetAt:unsigned, plan:planName,
  models:z.array(modelKey).nonempty().max(128),
  rows:z.array(z.tuple([digest,unsigned,unsigned,tokens,tokens,tokens])).nonempty().max(chunkSize),
})
type Scope = {id:string; plan:string; resetAt:number; start:number}
type Reply = RpcOutput<typeof devicesRpc>

function dbFile(root:string) { return join(root,'device-usage.sqlite') }

function usingDb<T>(root:string,write:boolean,read:(db:DatabaseSync)=>T) {
  const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')|undefined
  if (!sqlite) throw new Error('sqlite')
  if (write) mkdirSync(root,{recursive:true,mode:0o700})
  const path=dbFile(root)
  const db=new sqlite.DatabaseSync(path,{readOnly:!write})
  try {
    if (write) {
      chmodSync(path,0o600)
      db.exec(`CREATE TABLE IF NOT EXISTS imports (
        response TEXT PRIMARY KEY, owner TEXT, plan TEXT, reset INTEGER,
        at INTEGER, model TEXT, input INTEGER, cached INTEGER, output INTEGER
      );
      CREATE INDEX IF NOT EXISTS import_owner ON imports(owner,plan,reset);`)
    }
    return read(db)
  } finally { db.close() }
}

function scopeOf(local:Evidence,id:string,now:number):Scope|undefined {
  const current=local.points.filter(p=>p.id===id && p.minutes===10080 && p.at<=now && p.resetAt>now &&
    p.at>=p.resetAt-week-tolerance && p.used>=0 && p.used<=100).sort((a,b)=>b.at-a.at)
  const latest=current[0]
  if (!latest) return
  const resetAt=latest.resetAt
  const plan=planKey(latest.plan)
  if (!plan || !planName.safeParse(plan).success) return
  let start=resetAt-week
  // 无法确定切换瞬间，必须从新套餐第一次被核实的读数开始传递。
  let change=-Infinity
  for (const item of [local.points,local.requests]) {
    for (const r of item) {
      if (r.id===id && r.at>=start && r.at<=now && r.plan && planKey(r.plan)!==plan) change=Math.max(change,r.at)
    }
  }
  if (change>=start) {
    if (change>=latest.at) return
    const first=current.findLast(p=>p.at>change && Math.abs(resetAt-p.resetAt)<=tolerance && planKey(p.plan)===plan)
    if (!first) return
    start=first.at
  }
  return {id,resetAt,plan,start}
}

function importedRows(local:Evidence,now:number,root:string) {
  if(!existsSync(dbFile(root)))return []
  const seen=new Set(local.requests.map(r=>r.requestId))
  const rows:Usage[]=[]
  usingDb(root,false,db=>{
    const select=db.prepare(`SELECT response AS requestId, at, model, input, cached, output
      FROM imports WHERE owner=? AND plan=? AND reset BETWEEN ? AND ? AND at BETWEEN ? AND ?`)
    for(const id of new Set(local.points.filter(p=>p.resetAt>now&&p.minutes===10080).map(p=>p.id))){
      const scope=scopeOf(local,id,now)
      if(!scope)continue
      const {resetAt,start,plan}=scope
      for(const row of select.iterate(id,plan,resetAt-tolerance,resetAt+tolerance,start,now)){
        if(typeof row.requestId!=='string'||seen.has(row.requestId))continue
        seen.add(row.requestId)
        rows.push({...row,id,plan,imported:true} as Usage)
      }
    }
  })
  return rows
}

export function mergeDevices(local:Evidence,now:number,root=dataRoot()):Evidence {
  try {
    const extras=importedRows(local,now,root)
    return extras.length ? {points:local.points,requests:[...local.requests,...extras].sort((a,b)=>a.at-b.at)} : local
  } catch {
    return local
  }
}

function check(bytes:Buffer) { return createHash('sha256').update(bytes).digest('hex') }

function encode(scope:Scope,requests:Usage[]) {
  const models:string[]=[]
  const rows=requests.map(r=>{
    const key=pricingKey(r.model)
    const model=modelKey.safeParse(key).success ? key : 'unknown'
    if (!models.includes(model)) models.push(model)
    return [r.requestId,r.at,models.indexOf(model),r.input,r.cached,r.output]
  })
  const data=schema.parse({id:scope.id,resetAt:scope.resetAt,plan:scope.plan,models,rows})
  const bytes=gzipSync(JSON.stringify(data))
  return [marker,check(bytes),bytes.toString('base64url')].join('.')
}

function decode(packet:string,scope:Scope,now:number):Usage[]|DeviceStatus {
  if(packet.length>packageLimit)return 'limit'
  try {
    const parts=packet.split('.')
    const [version,checksum,body]=parts
    if(parts.length!==3||version!==marker||!/^[a-zA-Z0-9_-]+$/.test(body))return 'invalid'
    const compressed=Buffer.from(body,'base64url')
    if(compressed.toString('base64url')!==body||check(compressed)!==checksum)return 'invalid'
    const data=schema.parse(JSON.parse(gunzipSync(compressed,{maxOutputLength:400_000}).toString('utf8')))
    if(data.id!==scope.id)return 'identity'
    if(planKey(data.plan)!==scope.plan)return 'plan'
    if(data.resetAt<=now || Math.abs(data.resetAt-scope.resetAt)>tolerance)return 'cycle'
    const rows:Usage[]=[]
    const ids=new Set<string>()
    for (const [requestId,at,index,input,cached,output] of data.rows) {
      if(ids.has(requestId)||index>=data.models.length||input<cached||input+output<=0)return 'invalid'
      if(at<scope.start||at<data.resetAt-week||at>now)return 'cycle'
      ids.add(requestId)
      rows.push({id:scope.id,at,requestId,model:data.models[index],input,cached,output})
    }
    return rows
  } catch { return 'invalid' }
}

function storeRows(root:string,scope:Scope,now:number,rows:Usage[]) {
  if(!rows.length)return 0
  return usingDb(root,true,db=>{
    db.exec('BEGIN IMMEDIATE')
    db.prepare('DELETE FROM imports WHERE reset <= ?').run(now)
    const put=db.prepare('INSERT OR IGNORE INTO imports VALUES (?,?,?,?,?,?,?,?,?)')
    let added=0
    for (const r of rows) {
      added+=Number(put.run(r.requestId,scope.id,scope.plan,scope.resetAt,r.at,r.model,r.input,r.cached,r.output).changes)
    }
    if(Number(db.prepare('SELECT COUNT(*) n FROM imports').get()?.n)>maxStored) {
      db.exec('ROLLBACK')
      return -1
    }
    db.exec('COMMIT')
    return added
  })
}

export function registerDevices(server:PluginServerContext,directory:Directory,history:History,root=dataRoot()) {
  server.handle(devicesRpc,async input=>{
    const {id,action}=input
    const result:Reply={status:'ready',local:0,imported:0,pages:0}
    try {
      const {identities}=await directory.snapshot()
      const current=identities.find(i=>i.id===id)
      if(!current?.credentials.some(c=>c.userId && c.workspaceId && c.kind==='chatgpt'))return {...result,status:'identity' as const}
      if(action==='clear') {
        if(existsSync(dbFile(root)))usingDb(root,true,db=>db.prepare('DELETE FROM imports WHERE owner=?').run(id))
        history.invalidateDevices()
        return result
      }
      const local=await history.exportEvidence()
      const now=Date.now()
      const scope=scopeOf(local,id,now)
      if(!scope)return {...result,status:'cycle' as const}
      result.resetAt=scope.resetAt
      const own=local.requests.filter(r=>r.id===id&&!r.imported&&digest.safeParse(r.requestId).success&&
        r.at>=scope.start&&r.at<=now&&(r.startedAt??r.at)>=scope.start&&(!r.plan||planKey(r.plan)===scope.plan))
        .sort((a,b)=>a.at-b.at || a.requestId.localeCompare(b.requestId))
      result.local=own.length
      result.pages=Math.ceil(own.length/chunkSize)
      if(action==='export') {
        const start=input.page*chunkSize
        if(start>=own.length)result.status='empty'
        else {
          const packet=encode(scope,own.slice(start,start+chunkSize))
          if(packet.length>packageLimit)result.status='limit'
          else result.packet=packet
        }
      }
      if(action==='import') {
        const rows=decode(input.packet,scope,now)
        if(typeof rows==='string')return {...result,status:rows}
        const known=new Set(local.requests.map(r=>r.requestId))
        const added=storeRows(root,scope,now,rows.filter(r=>!known.has(r.requestId)))
        if(added<0)return {...result,status:'limit' as const}
        result.added=added
        history.invalidateDevices()
      }
      result.imported=importedRows(local,now,root).filter(r=>r.id===id).length
      return result
    } catch {return {...result,status:'unavailable' as const}}
  })
  return ()=>{}
}
