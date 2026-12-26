import { mkdirSync, chmodSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { dataRoot } from '../preferences.ts'
import type { Point, Usage, Evidence } from './types.ts'

const digest = (id:string) => createHash('sha256').update(id).digest('hex')
const evidenceVersion = 1
type Actual = {at:number;model:string;input:number;cached:number;output:number;threadId:string}

function hasEvidenceVersion(db:import('node:sqlite').DatabaseSync) {
  return db.prepare('PRAGMA table_info(verified_history)').all().some(row=>row.name==='evidence_version')
}

function prepareHistory(db:import('node:sqlite').DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS verified_history (
    response TEXT PRIMARY KEY, owner TEXT, at INTEGER, evidence_version INTEGER NOT NULL DEFAULT 0
  )`)
  // 旧推断只保留冲突标记。重新核对原始记录后，才能写入当前版本的归属。
  if (!hasEvidenceVersion(db)) db.exec('ALTER TABLE verified_history ADD COLUMN evidence_version INTEGER NOT NULL DEFAULT 0')
}

function contradicts(a:Usage,b:Actual|Usage) {
  return !Number.isFinite(b.at) || Math.abs(a.at-b.at)>60_000 ||
    a.input!==b.input || a.output!==b.output || a.cached!==b.cached
}

export function withSessionUsage(sources:Evidence[], actual:Map<string,Actual|null>) {
  const requests = new Map<string,Usage>()
  const collisions = new Set<string>()
  for (const source of sources) {
    for (const row of source.requests) {
      if (!row.requestId || !row.id || !Number.isFinite(row.at)) continue
      const requestId = digest(row.requestId)
      const record = actual.get(row.requestId)
      const previous = requests.get(requestId)
      if (record === null || record && contradicts(row,record) ||
          previous && (previous.id !== row.id || contradicts(row,previous))) {
        collisions.add(requestId)
        continue
      }
      // 网关可以重命名模型，但同一响应的时间和各项用量必须相符。
      const match = record ?? row
      requests.set(requestId,{
        requestId, id:row.id, at:match.at, startedAt:row.startedAt, relay:row.relay,
        input:match.input, cached:match.cached, output:match.output, model:match.model,
      })
    }
  }
  for (const id of collisions) requests.delete(id)
  return {points:sources.flatMap(s=>s.points),requests:[...requests.values()],collisions}
}

export function checkpoint(batch:ReturnType<typeof withSessionUsage>,now:number,root=dataRoot()):Evidence {
  const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')|undefined
  const path = join(root,'capacity.sqlite')
  if (!sqlite || (!existsSync(path) && !batch.points.length && !batch.requests.length && !batch.collisions.size)) return batch
  mkdirSync(root,{recursive:true,mode:0o700})
  const db = new sqlite.DatabaseSync(path)
  try {
    chmodSync(path,0o600)
    db.exec(`
      CREATE TABLE IF NOT EXISTS observations (
        owner TEXT, at INTEGER, minutes INTEGER, reset INTEGER, used REAL, plan TEXT,
        PRIMARY KEY(owner,at,minutes,reset)
      );
      CREATE TABLE IF NOT EXISTS records (
        response TEXT PRIMARY KEY, owner TEXT, at INTEGER, started INTEGER,
        model TEXT, input INTEGER, cached INTEGER, output INTEGER
      );
      CREATE TABLE IF NOT EXISTS response_owners (
        response TEXT PRIMARY KEY, owner TEXT, at INTEGER
      );
      CREATE TABLE IF NOT EXISTS route_owners (
        relay TEXT PRIMARY KEY, owner TEXT NOT NULL, since INTEGER NOT NULL
      );
      BEGIN IMMEDIATE;
    `)
    prepareHistory(db)
    const cutoff = now - 28*86400000
    db.exec('INSERT OR IGNORE INTO response_owners SELECT response,owner,at FROM records')
    db.prepare('DELETE FROM response_owners WHERE at < ?').run(now-365*86400000)
    db.prepare('DELETE FROM verified_history WHERE at < ?').run(now-365*86400000)
    db.prepare('DELETE FROM observations WHERE at < ?').run(cutoff)
    db.prepare('DELETE FROM records WHERE at < ?').run(cutoff)
    const point = db.prepare('INSERT OR IGNORE INTO observations VALUES (?,?,?,?,?,?)')
    for (const p of batch.points) {
      if (p.at >= cutoff && p.at<=now && p.minutes === 10080) point.run(p.id,p.at,p.minutes,p.resetAt,p.used,p.plan ?? null)
    }
    const record = db.prepare(`
      INSERT INTO records VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(response) DO UPDATE SET
        owner=CASE WHEN records.owner=excluded.owner THEN records.owner ELSE NULL END,
        model=excluded.model,input=excluded.input,cached=excluded.cached,output=excluded.output,
        started=coalesce(records.started,excluded.started),at=excluded.at
      WHERE records.owner IS NOT NULL AND (records.owner IS NOT excluded.owner OR
        records.model!=excluded.model OR records.input!=excluded.input OR
        records.cached!=excluded.cached OR records.output!=excluded.output OR
        (records.started IS NULL AND excluded.started IS NOT NULL))
    `)
    const binding = db.prepare(`INSERT INTO route_owners VALUES (?,?,0)
      ON CONFLICT(relay) DO UPDATE SET owner=excluded.owner,since=? WHERE owner!=excluded.owner`)
    const read = db.prepare('SELECT since FROM route_owners WHERE relay=?')
    const boundaries = new Map<string,number>()
    for (const r of batch.requests) {
      // 网关的供应商 ID 可能被复用；一旦观察到换号，不能用新身份回填旧日志。
      if (r.relay) {
        if (!boundaries.has(r.relay)) {
          binding.run(r.relay,r.id,now)
          boundaries.set(r.relay,Number(read.get(r.relay)?.since ?? now))
        }
        if ((r.startedAt ?? r.at)<boundaries.get(r.relay)!) continue
      }
      if (r.at >= cutoff && r.at<=now) record.run(r.requestId,r.id,r.at,r.startedAt ?? null,r.model,r.input,r.cached,r.output)
    }
    for (const id of batch.collisions) record.run(id,null,now,null,'',0,0,0)
    db.exec(`
      INSERT INTO response_owners SELECT response,owner,at FROM records WHERE 1
      ON CONFLICT(response) DO UPDATE SET owner=NULL WHERE response_owners.owner IS NOT excluded.owner;
      UPDATE records SET owner=NULL WHERE owner IS NOT NULL AND response IN
        (SELECT response FROM response_owners WHERE owner IS NULL);
    `)
    db.exec('COMMIT')
    const points = db.prepare('SELECT owner AS id,at,minutes,reset AS resetAt,used,plan FROM observations').all() as unknown as Point[]
    const requests = db.prepare('SELECT response AS requestId,owner AS id,at,started AS startedAt,model,input,cached,output FROM records WHERE owner IS NOT NULL').all() as unknown as Usage[]
    return {points:[...points,...batch.points.filter(p=>p.minutes!==10080)],requests}
  } finally {
    db.close()
  }
}

export function storeHistory(rows:Usage[], now:number, root=dataRoot()) {
  const sqlite=process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')|undefined
  const path=join(root,'capacity.sqlite')
  if(!sqlite||!existsSync(path))return
  const db=new sqlite.DatabaseSync(path)
  try {
    db.exec('BEGIN IMMEDIATE')
    prepareHistory(db)
    const insert=db.prepare(`INSERT INTO verified_history (response,owner,at,evidence_version) VALUES (?,?,?,?)
      ON CONFLICT(response) DO UPDATE SET
        owner=CASE WHEN verified_history.evidence_version<excluded.evidence_version THEN excluded.owner ELSE NULL END,
        at=excluded.at, evidence_version=excluded.evidence_version
      WHERE verified_history.owner IS NOT NULL AND
        (verified_history.evidence_version<excluded.evidence_version OR
         (verified_history.evidence_version=excluded.evidence_version AND verified_history.owner<>excluded.owner))`)
    for (const row of rows) if(row.at<=now)insert.run(row.requestId,row.id,row.at,evidenceVersion)
    db.exec('COMMIT')
  } finally {db.close()}
}

export function readOwners(root=dataRoot(),includeConflicts=false,includeReconciled=true) {
  const sqlite=process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')|undefined
  const path=join(root,'capacity.sqlite')
  if (!sqlite || !existsSync(path)) return new Map<string,string>()
  const db=new sqlite.DatabaseSync(path,{readOnly:true})
  try {
    const cutoff=Date.now()-365*86400000
    const rows=db.prepare('SELECT response,owner FROM response_owners WHERE at >= ?').all(cutoff)
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='verified_history'").get()) {
      const version=includeReconciled && hasEvidenceVersion(db)
      const extra=db.prepare(`SELECT response,owner FROM verified_history v WHERE v.at >= ? AND
        (v.owner IS NULL${version?' OR v.evidence_version=?':''}) AND
        NOT EXISTS(SELECT 1 FROM response_owners r WHERE r.response=v.response)`)
      for (const row of extra.iterate(cutoff,...(version?[evidenceVersion]:[]))) rows.push(row)
    }
    return new Map(rows.flatMap(r=>r.owner || includeConflicts ? [[String(r.response),String(r.owner??'')] as const] : []))
  } finally {db.close()}
}
