import {chmodSync,existsSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import {fingerprintJob,type Job,type Summary} from '../../shared/fingerprint.ts'
import {dataRoot} from '../preferences.ts'

export function summarize(job:Job):Summary {
  const {id,startedAt,endedAt,state,manual,total,ok,failed,version,label,prediction}=job
  return {id,startedAt,endedAt,state,manual,total,ok,failed,version,label,prediction}
}

export class FingerprintHistory {
  private root:string
  constructor(root=dataRoot()) {this.root=root}

  private db<T>(write:boolean,run:(db:DatabaseSync)=>T) {
    const file=join(this.root,'fingerprint-jobs.sqlite')
    if (!write && !existsSync(file)) return
    const sqlite=process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')|undefined
    if (!sqlite) throw Error('storage')
    let db:DatabaseSync|undefined
    try {
      if (write) mkdirSync(this.root,{recursive:true,mode:0o700})
      db=new sqlite.DatabaseSync(file,{readOnly:!write})
      if (write) {
        chmodSync(file,0o600)
        db.exec(`PRAGMA secure_delete=ON;
          CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
          BEGIN IMMEDIATE;`)
      }
      const result=run(db)
      if (write) db.exec('COMMIT')
      return result
    } catch {throw Error('storage')}
    finally {db?.close()}
  }

  recent() {
    return this.db(false,db=>{
      const jobs:Job[]=[]
      for (const row of db.prepare('SELECT payload FROM jobs ORDER BY rowid DESC LIMIT 20').iterate()) {
        try {
          const job=fingerprintJob.safeParse(JSON.parse(String(row.payload)))
          if (job.success) jobs.push(job.data)
        } catch {continue}
      }
      return jobs
    })??[]
  }

  save(job:Job) {
    this.db(true,db=>{
      db.prepare('INSERT OR REPLACE INTO jobs(id,payload) VALUES(?,?)').run(job.id,JSON.stringify(job))
      db.exec('DELETE FROM jobs WHERE rowid NOT IN (SELECT rowid FROM jobs ORDER BY rowid DESC LIMIT 20)')
    })
  }

  clear() {
    if (existsSync(join(this.root,'fingerprint-jobs.sqlite'))) this.db(true,db=>db.exec('DELETE FROM jobs'))
  }
}
