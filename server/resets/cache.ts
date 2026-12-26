import { mkdir,readFile,rename,stat,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { resetPart,type FeedKey,type ResetPart } from '../../shared/resets.ts'
import { resetEndpoints } from '../proxy.ts'

export type Part={data:ResetPart;at:number;failed?:boolean;restored?:boolean}
const saved=z.object({at:z.number().int().positive(),data:resetPart})
const limit=8*1024*1024

export class ResetCache {
  readonly entries=new Map<FeedKey,Part>()
  readonly ready:Promise<void>
  private root:string
  private path:string
  private pending=Promise.resolve()
  private dirty=false

  constructor(root:string) {
    this.root=root
    this.path=join(root,'reset-tracker.json')
    this.ready=this.restore().catch(()=>{})
  }

  private async restore() {
    const file=await stat(this.path)
    if (!file.isFile() || file.size>limit) return
    const content=JSON.parse(await readFile(this.path,'utf8'))
    if (content?.version!==1) return
    for (const key of Object.keys(resetEndpoints) as FeedKey[]) {
      const item=saved.safeParse(content.feeds?.[key])
      if (item.success && item.data.at<=Date.now() && !item.data.data.stale) {
        this.entries.set(key,{...item.data,restored:true})
      }
    }
  }

  set(key:FeedKey,part:Part) {
    this.entries.set(key,part)
    this.dirty=true
  }

  reconcile() {
    const withdrawn=new Set<string>()
    const latest=new Map<string,{at:number;target:number}>()
    for (const [key,part] of this.entries) {
      if (part.data.stale || (key!=='status' && key!=='forecast')) continue
      if (part.data.withdrawn) withdrawn.add('scheduled:'+part.data.withdrawn)
      for (const event of part.data.events) {
        if (event.kind!=='scheduled' || !event.target) continue
        const old=latest.get(event.id)
        if (!old || part.at>old.at || (part.at===old.at && key==='status')) {
          latest.set(event.id,{at:part.at,target:event.target})
        }
      }
    }
    // 同一公告改期或撤回时，另一站的旧缓存不能把它恢复到原来的时间。
    for (const part of this.entries.values()) {
      part.data.events=part.data.events.filter(e=>{
        if (e.kind!=='scheduled') return true
        const revision=latest.get(e.id)
        return !withdrawn.has(e.id) && (!revision || revision.target===e.target)
      })
    }
  }

  save() {
    if (!this.dirty) return this.pending
    this.dirty=false
    this.pending=this.pending.then(async()=>{
      // 每次只保存各来源最后一份有效的公开数据，不写入账号、提醒状态或请求参数。
      const feeds=Object.fromEntries([...this.entries].flatMap(([key,{at,data}])=>data.stale?[]:[[key,{at,data}]]))
      const text=JSON.stringify({version:1,feeds})
      if (Buffer.byteLength(text)>limit) return
      await mkdir(this.root,{recursive:true,mode:0o700})
      const temp=this.path+'.'+process.pid+'.tmp'
      await writeFile(temp,text,{mode:0o600})
      await rename(temp,this.path)
    }).catch(()=>{this.dirty=true})
    return this.pending
  }
}
