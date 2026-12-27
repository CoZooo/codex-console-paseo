import {createHash} from 'node:crypto'
import {chmodSync, existsSync, mkdirSync} from 'node:fs'
import {join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import {z} from 'zod'
import type {BankInfo} from '../../shared/fingerprint.ts'
import {dataRoot} from '../preferences.ts'
import {dubiasFile, systemProxy} from '../proxy.ts'
import {compileDetector, type Detector, type ReferenceBank} from './core.ts'

const revision = z.string().regex(/^[a-f0-9]{40}$/)
const title = z.string().trim().min(1).max(160).regex(/^[^\x00-\x1f\x7f]+$/)
const manifest = z.object({
  schema:z.literal('robust-number-fingerprint-bank'),
  built_at:z.iso.datetime({offset:true}),
  reference_sha256:z.string().regex(/^[a-f0-9]{64}$/),
  models:z.array(z.object({
    id:title,display_name:title,family:title,family_name:title,
    response_count:z.number().int().positive().max(1000000),
  })).min(2).max(2048),
})
const entry = z.object({sha:revision,type:z.literal('blob'),size:z.number().int().positive()})
type Loaded = {info:BankInfo;score:Detector}
type Version = {version:string;checkedAt:number;metadata:string;bankBlob:string;detectorBlob:string}
type Saved = Version & {slot:string;binary:Uint8Array;digest:string}
type Dependencies = {proxy:typeof systemProxy;file:typeof dubiasFile;compile:typeof compileDetector}

function parse<T>(fn:()=>T):T {
  try { return fn() } catch { throw Error('invalidBank') }
}

function readBank(json:string) {
  // 排名只依赖模型列表及样本数，不保留原始的数十兆统计向量。
  const bank=manifest.parse(JSON.parse(json))
  if (new Set(bank.models.map(m=>m.id)).size!==bank.models.length) throw Error('invalidBank')
  return bank
}

function describe(version:string,checkedAt:number,bank:ReferenceBank):BankInfo {
  return {version,builtAt:bank.built_at,checkedAt,models:bank.models.map(m=>m.id),
    samples:bank.models.reduce((sum,m)=>sum+m.response_count,0)}
}

function blobs(json:Buffer) {
  const tree=JSON.parse(json.toString('utf8'))
  if (tree.truncated || !Array.isArray(tree.tree)) throw Error('invalidBank')
  const read=(path:string,limit:number)=>{
    const files=tree.tree.filter((e:{path:string})=>e.path===path)
    if (files.length!==1) throw Error('invalidBank')
    return entry.extend({size:entry.shape.size.max(limit)}).parse(files[0])
  }
  return {
    bank:read('data/unified_bank.json',64*1024*1024),
    detector:read('data/shared_detector.bin',48*1024*1024),
  }
}

function verify(data:Buffer,expected:z.infer<typeof entry>) {
  const id=createHash('sha1').update('blob '+data.length+'\0').update(data).digest('hex')
  if (data.length!==expected.size || id!==expected.sha) throw Error('invalidBank')
}

function checksum(version:string,metadata:string,bytes:Uint8Array) {
  return createHash('sha256').update(version).update(metadata).update(bytes).digest('hex')
}

export class FingerprintBank {
  private root:string
  private deps:Dependencies
  private current?:Loaded
  private pending?:Promise<BankInfo>
  private restored=new Map<string,Promise<Loaded>>()

  constructor(root=dataRoot(),deps:Partial<Dependencies>={}) {
    this.root=root
    this.deps={proxy:systemProxy,file:dubiasFile,compile:compileDetector,...deps}
  }

  private db<T>(write:boolean,operation:(db:DatabaseSync)=>T):T|undefined {
    const path=join(this.root,'fingerprint-bank.sqlite')
    if (!write && !existsSync(path)) return
    const sqlite=process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')|undefined
    if (!sqlite) throw Error('storage')
    let db:DatabaseSync|undefined
    try {
      if (write) mkdirSync(this.root,{recursive:true,mode:0o700})
      db=new sqlite.DatabaseSync(path,{readOnly:!write})
      if (write) {
        chmodSync(path,0o600)
        db.exec(`CREATE TABLE IF NOT EXISTS banks (
          slot TEXT PRIMARY KEY, version TEXT NOT NULL, checkedAt INTEGER NOT NULL, metadata TEXT NOT NULL,
          bankBlob TEXT NOT NULL, detectorBlob TEXT NOT NULL, digest TEXT NOT NULL, binary BLOB NOT NULL
        ); BEGIN IMMEDIATE;`)
      }
      const value=operation(db)
      if (write) db.exec('COMMIT')
      return value
    } catch {throw Error('storage')}
    finally {db?.close()}
  }

  private head() {
    return this.db(false,db=>db.prepare(`SELECT version, checkedAt, metadata, bankBlob, detectorBlob
      FROM banks WHERE slot='current'`).get() as Version|undefined)
  }

  async info():Promise<BankInfo|undefined> {
    if (this.current) return this.current.info
    const row=this.head()
    if (!row) return
    return parse(()=>describe(revision.parse(row.version),row.checkedAt,readBank(row.metadata)))
  }

  private cached(version?:string) {
    if (this.current && (!version || this.current.info.version===version)) return this.current
    const row=this.db(false,db=>db.prepare(`SELECT * FROM banks WHERE
      ${version?'version=?':"slot='current'"} AND length(binary)<=50331648 AND length(metadata)<=2097152
      ORDER BY slot LIMIT 1`).get(...(version?[version]:[])) as Saved|undefined)
    if (!row) return
    const loaded=parse(()=>{
      if (checksum(row.version,row.metadata,row.binary)!==row.digest) throw Error('invalidBank')
      const bank=readBank(row.metadata)
      return {info:describe(revision.parse(row.version),row.checkedAt,bank),score:this.deps.compile(row.binary,bank)}
    })
    if (row.slot==='current') this.current=loaded
    return loaded
  }

  async load(version?:string,signal:AbortSignal=new AbortController().signal):Promise<Loaded> {
    signal.throwIfAborted()
    if (version!==undefined && !revision.safeParse(version).success) throw Error('missingBank')
    const previous=this.cached(version)
    if (previous) return previous
    if (!version) throw Error('missingBank')
    const existing=this.restored.get(version)
    if (existing) return existing
    // 历史任务重试始终使用原版，不把历史库切换为默认库。
    const pending=this.download(false,signal,version).finally(()=>this.restored.delete(version))
    this.restored.set(version,pending)
    return pending
  }

  update(force:boolean,signal:AbortSignal):Promise<BankInfo> {
    if (this.pending) return this.pending
    this.pending=this.download(force,signal).then(loaded=>loaded.info).finally(()=>{this.pending=undefined})
    return this.pending
  }

  private async download(force:boolean,signal:AbortSignal,old?:string):Promise<Loaded> {
    signal.throwIfAborted()
    const proxy=await this.deps.proxy().catch(()=>null)
    if (!proxy) throw Error('proxy')
    const read=async(key:Parameters<typeof dubiasFile>[0],sha:string)=>{
      signal.throwIfAborted()
      const bytes=await this.deps.file(key,sha,proxy,signal).catch(()=>{
        signal.throwIfAborted()
        throw Error('download')
      })
      signal.throwIfAborted()
      return bytes
    }
    const version=old ?? revision.safeParse((await read('revision','')).toString('utf8').trim()).data
    if (!version) throw Error('invalidBank')
    const tree=await read('tree',version)
    const files=parse(()=>blobs(tree))
    const last=!old && !force && this.head()
    // 仅文档变更时复用已校验的数据，不重下整个指纹库。
    if (last && last.bankBlob===files.bank.sha && last.detectorBlob===files.detector.sha) {
      let cached:Loaded|undefined
      try {cached=this.cached()} catch {}
      if (cached) {
        const checkedAt=Date.now()
        this.db(true,db=>db.prepare("UPDATE banks SET checkedAt=? WHERE slot='current'").run(checkedAt))
        this.current={...cached,info:{...cached.info,checkedAt}}
        return this.current
      }
    }
    const bank=await read('bank',version).then(bytes=>{
      verify(bytes,files.bank)
      return parse(()=>readBank(bytes.toString('utf8')))
    })
    const binary=await read('detector',version)
    verify(binary,files.detector)
    const score=parse(()=>this.deps.compile(binary,bank))
    const info=describe(version,Date.now(),bank)
    const metadata=JSON.stringify(bank)
    const digest=checksum(version,metadata,binary)
    signal.throwIfAborted()
    this.db(true,db=>{
      // 只有两份文件都校验、编译成功，才在同一事务中替换并留存上一版。
      if (!old) db.prepare("UPDATE OR REPLACE banks SET slot='previous' WHERE slot='current' AND version<>?").run(version)
      db.prepare('INSERT OR REPLACE INTO banks VALUES (?,?,?,?,?,?,?,?)').run(
        old?'historical':'current',version,info.checkedAt,metadata,files.bank.sha,files.detector.sha,digest,binary,
      )
    })
    const result={info,score}
    if (!old) this.current=result
    return result
  }
}
