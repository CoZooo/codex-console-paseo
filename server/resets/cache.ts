import { mkdir,readFile,rename,stat,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { resetPart,type FeedKey,type ResetPart,type ResetEvent } from '../../shared/resets.ts'
import { resetEndpoints } from '../proxy.ts'
import { deadlineTime,mergeEvents } from './feeds.ts'
import { resetSchedule } from './signals.ts'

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
  private previous:ResetEvent[]=[]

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
    this.reconcile()
  }

  set(key:FeedKey,part:Part) {
    this.entries.set(key,part)
    this.dirty=true
  }

  reconcile() {
    const withdrawn=new Set<string>()
    const latest=new Map<string,{at:number;target:number}>()
    const byPost=new Map<string,Set<string>>()
    for (const [key,part] of this.entries) {
      if (key==='forecast' || part.data.stale) continue
      for (const e of part.data.events) if (e.kind==='scheduled' && e.url) {
        const post='scheduled:'+e.url.split('/').pop()
        if (!byPost.has(post)) byPost.set(post,new Set())
        byPost.get(post)!.add(e.id)
      }
    }
    const canonical=(id:string)=>{
      const ids=byPost.get(id)
      return ids?.size===1 ? [...ids][0] : id
    }
    for (const [key,part] of this.entries) {
      if (part.data.stale || (key!=='status' && key!=='forecast' && key!=='resets')) continue
      const canceled=part.data.withdrawn
      for (const id of Array.isArray(canceled)?canceled:canceled?[canceled]:[]) withdrawn.add(canonical('scheduled:'+id))
      for (const event of part.data.events) {
        if (event.kind!=='scheduled' || !event.target) continue
        event.target=deadlineTime(event.target)
        const id=canonical(event.id)
        const old=latest.get(id)
        if (!old || part.at>old.at || (part.at===old.at && key==='status')) {
          latest.set(id,{at:part.at,target:event.target})
        }
      }
    }
    // 同一公告改期或撤回时，另一站的旧缓存不能把它恢复到原来的时间。
    for (const part of this.entries.values()) {
      part.data.events=part.data.events.filter(e=>{
        if (e.kind!=='scheduled') return true
        const id=canonical(e.id)
        const revision=latest.get(id)
        return !withdrawn.has(id) && (!revision || revision.target===e.target)
      })
    }
    // 来源常在确认一轮时删除相应预告。先按上次队列匹配，再记下后续轮次已经历的确认。
    const now=Date.now()
    const active=[...this.entries.values()].flatMap(p=>p.data.stale?[]:p.data.events)
    const plans=active.filter(e=>e.kind==='scheduled' && e.target)
    for (const e of plans) {
      const prior=this.previous.find(p=>p.target===e.target)
      if (prior?.confirmedThrough) e.confirmedThrough=prior.confirmedThrough
    }
    const removed=this.previous.filter(e=>!withdrawn.has(canonical(e.id))&&!latest.has(canonical(e.id)))
    const events=mergeEvents([...active,...removed])
    const {upcoming}=resetSchedule(events,now)
    const confirmed=events.find(e=>e.kind==='regular'&&e.confirmed&&e.at<=now)
    const pending=new Set(upcoming.map(e=>e.target))
    for (const e of plans) if (pending.has(e.target) && confirmed && confirmed.at>e.at) {
      e.confirmedThrough=Math.max(e.confirmedThrough??0,confirmed.at)
    }
    this.previous=plans.filter(e=>pending.has(e.target))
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
