import {randomUUID} from 'node:crypto'
import type {PluginServerContext} from '@getpaseo/plugin/server'
import {
  fingerprintFailure,fingerprintRpc,supportsEffort,type BankInfo,type Command,type Failure,type FingerprintState,
  type Job,type Result,type Sample,
} from '../../shared/fingerprint.ts'
import type {Directory} from '../routing.ts'
import type {Preferences} from '../preferences.ts'
import {FingerprintBank} from './bank.ts'
import {generateChallenges,parseNumbers,type Detector} from './core.ts'
import {FingerprintHistory,summarize} from './history.ts'
import {readSample} from './sample.ts'
import {catalog,type Catalog,type Sender} from './sources.ts'

type Run=Extract<Command,{action:'manual'|'start'|'retry'}>
type Store=Pick<FingerprintBank,'load'|'update'|'info'>
const day=86_400_000
const interruption=(s:Sample)=>s.state==='running'||s.state==='queued'
const queued=(attempts=0):Sample=>({state:'queued',attempts,count:0})

function reason(error:unknown,fallback:Failure,signal?:AbortSignal):Failure {
  if (signal?.aborted) return signal.reason?.name==='TimeoutError'?'timeout':'cancelled'
  return fingerprintFailure.safeParse(error instanceof Error ? error.message : '').data??fallback
}

function accept(s:Sample,text:string,expected:number) {
  const numbers=parseNumbers(text)
  s.count=numbers.length
  s.numbers=numbers.slice(0,expected)
  if (numbers.length<Math.max(80,Math.ceil(expected*0.55))) {
    s.state='failed'
    s.error='insufficient'
  } else s.state='ok'
}

function rank(job:Job,result:Result,score:Detector) {
  result.error=undefined
  result.ranking=[]
  result.modelLike=undefined
  if (!result.samples.some(s=>s.state==='ok')) return
  try {
    const data=score(result.samples.map((s,i)=>({
      text:s.state==='ok'?s.numbers!.join(','):'',expected_count:job.prompts[i].expected_count,
    })))
    result.modelLike=data.sequence?.model_like
    result.ranking=data.results.map(r=>({model:r.model,name:r.display_name,family:r.family_name,score:r.score,probability:r.probability}))
  } catch { result.error='scoring' }
}

function totals(job:Job) {
  const samples=job.targets.flatMap(t=>t.samples)
  job.ok=samples.filter(s=>s.state==='ok').length
  job.failed=samples.filter(s=>s.state==='failed'||s.state==='cancelled').length
  job.prediction=job.targets.length===1?job.targets[0].ranking[0]?.name:undefined
}

function finish(job:Job,error?:Failure) {
  for (const result of job.targets) {
    for (const s of result.samples) if (interruption(s)) {
      s.state=error==='cancelled'?'cancelled':'failed'
      s.error=error??'network'
    }
  }
  totals(job)
  job.error=error==='cancelled'?undefined:error
  job.state=error==='cancelled'?'cancelled':error || !job.ok || job.targets.every(t=>t.error)?'failed':'done'
  job.endedAt=Date.now()
}

function prepare(cmd:Run,prior?:Job):Job {
  if (cmd.action==='retry') {
    if (!prior || prior.manual) throw Error('missing')
    if (cmd.sample!==undefined && cmd.target===undefined) throw Error('invalidInput')
    // 每个目标保留原先的三个位置，成功样本不重发，也不参与下次任务分配。
    const job=structuredClone(prior)
    let pending=0
    job.targets.forEach((target,t)=>{
      if (cmd.target!==undefined && cmd.target!==t) return
      if (target.error==='scoring' && cmd.sample===undefined) pending++
      target.samples.forEach((s,i)=>{
        if (cmd.sample!==undefined && cmd.sample!==i || s.state==='ok') return
        target.samples[i]=queued(s.attempts)
        pending++
      })
    })
    if (!pending) throw Error('noFailures')
    job.startedAt=Date.now()
    job.endedAt=undefined
    job.error=undefined
    job.state='running'
    totals(job)
    return job
  }
  const manual=cmd.action==='manual'
  const targets=manual?[{account:'manual',model:'manual'}]:cmd.targets
  if (new Set(targets.map(t=>JSON.stringify([t.account,t.model]))).size!==targets.length) throw Error('invalidTarget')
  return {
    id:randomUUID(),startedAt:Date.now(),state:'running',version:'',manual,
    prompts:manual?cmd.prompts:generateChallenges(),parallel:manual?1:cmd.parallel,effort:manual?'default':cmd.effort,
    timeout:manual?0:cmd.timeout,ok:0,failed:0,total:targets.length*3,
    label:manual?cmd.label??'':targets.map(t=>t.model).join(', ').slice(0,250),
    targets:targets.map(t=>({...t,name:'',samples:[queued(),queued(),queued()],ranking:[]})),
  }
}

export class Fingerprints {
  private bank:Store
  private catalog:(signal:AbortSignal)=>Promise<Catalog>
  private history:FingerprintHistory
  private jobs?:Job[]
  private active?:Job
  private current?:AbortController
  private stop=new AbortController()
  private updating=false
  private bankError?:Failure
  private saveError?:Failure
  private checked=0

  constructor(bank:Store,models:(signal:AbortSignal)=>Promise<Catalog>,history=new FingerprintHistory()) {
    this.bank=bank
    this.catalog=models
    this.history=history
  }

  private init() {
    if (this.jobs) return
    const records=this.history.recent()
    for (const job of records) if (job.state==='running') {
      finish(job,'cancelled')
      this.history.save(job)
    }
    this.active=records[0]
    this.jobs=records
  }

  private save(job:Job) {
    try {this.history.save(job);this.saveError=undefined}
    catch {this.saveError='storage'}
  }

  private async refresh(force:boolean,signal:AbortSignal) {
    this.updating=true
    this.bankError=undefined
    this.checked=Date.now()
    const deadline=AbortSignal.any([signal,AbortSignal.timeout(180_000)])
    try {await this.bank.update(force,deadline)}
    catch (e) {if (!signal.aborted) this.bankError=reason(e,'download',deadline)}
    finally {this.updating=false}
  }

  private async detector(job:Job,signal:AbortSignal) {
    if (!job.version) {
      const bank=await this.bank.info().catch(()=>undefined)
      if (!bank || (Date.now()-bank.checkedAt>=day && Date.now()-this.checked>900_000)) {
        await this.refresh(false,signal)
        if (!bank && this.bankError) throw Error(this.bankError)
      }
    }
    const loaded=await this.bank.load(job.version||undefined,AbortSignal.any([signal,AbortSignal.timeout(180_000)]))
    job.version=loaded.info.version
    return loaded.score
  }

  private async request(job:Job,target:Result,index:number,sender:Sender,signal:AbortSignal) {
    const start=Date.now()
    const deadline=AbortSignal.any([signal,AbortSignal.timeout(job.timeout*1000)])
    const s=target.samples[index]
    s.state='running'
    s.attempts++
    s.protocol=sender.protocol
    const challenge=job.prompts[index]
    try {
      const response=await sender.send(challenge.prompt,target.effort??job.effort,deadline)
      let at=0
      const reply=await readSample(response,deadline,text=>{
        if (Date.now()-at>180) {s.count=parseNumbers(text).length;at=Date.now()}
      })
      deadline.throwIfAborted()
      s.responseModel=reply.model
      s.routedProvider=reply.routedProvider
      s.routedModel=reply.routedModel
      s.input=reply.input
      s.output=reply.output
      accept(s,reply.text,challenge.expected_count)
    } catch (e) {
      s.error=reason(e,'network',deadline)
      s.state=s.error==='cancelled'?'cancelled':'failed'
    } finally {s.duration=Date.now()-start}
  }

  private async execute(job:Job,cmd:Run,signal:AbortSignal) {
    if (cmd.action==='manual') {
      job.targets[0].samples.forEach((s,i)=>accept(s,cmd.replies[i],job.prompts[i].expected_count))
      totals(job)
      this.save(job)
    }
    const score=await this.detector(job,signal)
    signal.throwIfAborted()
    if (cmd.action==='manual') {
      rank(job,job.targets[0],score)
      return
    }
    if (cmd.action==='retry' && cmd.sample===undefined) job.targets.forEach((result,i)=>{
      if (result.error==='scoring' && (cmd.target===undefined || cmd.target===i)) rank(job,result,score)
    })
    if (!job.targets.some(t=>t.samples.some(interruption))) return
    const choices=await this.catalog(signal)
    signal.throwIfAborted()
    const queue:Array<()=>Promise<void>>=[]
    for (const result of job.targets) {
      if (!result.samples.some(interruption)) continue
      const source=choices.sources.find(s=>s.id===result.account)
      if (source) result.name=source.name
      const sender=choices.resolve(result)
      if (!sender || source?.error || !supportsEffort(source,result.model,result.effort??job.effort)) {
        for (const sample of result.samples) if (interruption(sample)) {
          sample.state='failed'
          sample.error=source?.error??(sender?'unsupported':'invalidTarget')
        }
        continue
      }
      result.samples.forEach((s,index)=>{
        if (!interruption(s)) return
        queue.push(async()=>{
          await this.request(job,result,index,sender,signal)
          if (s.state==='ok' || !result.samples.some(interruption)) rank(job,result,score)
          totals(job)
          this.save(job)
        })
      })
    }
    totals(job)
    this.save(job)
    await Promise.all(Array.from({length:Math.min(job.parallel,queue.length)},async()=>{
      while (!signal.aborted) {
        const work=queue.shift()
        if (!work) return
        await work()
      }
    }))
    if (signal.aborted) {
      for (const result of job.targets) if (result.samples.some(interruption)) rank(job,result,score)
    }
  }

  private launch(cmd:Run) {
    const prior=cmd.action==='retry'?this.jobs?.find(j=>j.id===cmd.id):undefined
    const job=prepare(cmd,prior)
    const controller=new AbortController()
    const signal=AbortSignal.any([this.stop.signal,controller.signal])
    this.current=controller
    this.active=job
    this.jobs=this.jobs!.filter(j=>j.id!==job.id)
    this.save(job)
    const end=(error?:Failure)=>{
      finish(job,signal.aborted?'cancelled':error)
      this.current=undefined
      this.jobs=[job,...this.jobs!].slice(0,20)
      this.save(job)
    }
    void this.execute(job,cmd,signal).then(()=>end(),e=>end(reason(e,'network',signal)))
  }

  async handle(cmd:Command):Promise<FingerprintState> {
    const extra:Partial<FingerprintState>={}
    try {
      this.init()
      switch(cmd.action) {
        case 'state':break
        case 'catalog':extra.catalog=(await this.catalog(this.stop.signal)).sources;break
        case 'detail':
          extra.detail=this.jobs?.find(j=>j.id===cmd.id)
          if (!extra.detail) extra.error='missing'
          break
        case 'newPrompts':extra.prompts=generateChallenges();break
        case 'cancel':
          if (this.active?.id!==cmd.id || !this.current) extra.error='missing'
          else this.current.abort()
          break
        default:
          if (this.current || this.updating || this.stop.signal.aborted) extra.error='busy'
          else if (cmd.action==='clear') {
            this.history.clear()
            this.active=undefined
            this.jobs=[]
            this.saveError=undefined
          } else if (cmd.action==='update') void this.refresh(!!cmd.force,this.stop.signal)
          else this.launch(cmd)
      }
    } catch(e) { extra.error=reason(e,'invalidInput') }
    let bank:BankInfo|undefined
    try {bank=await this.bank.info()}
    catch(e) {this.bankError=reason(e,'storage')}
    return {bank,bankError:this.bankError,updating:this.updating,active:this.active,
      history:this.jobs?.map(summarize)??[],error:this.saveError,...extra}
  }

  dispose() {this.stop.abort()}
}

export function registerFingerprint(server:PluginServerContext,directory:Directory,settings:Preferences) {
  const jobs=new Fingerprints(new FingerprintBank(),async signal=>{
    directory.configure(await settings.read())
    return catalog(directory,signal)
  })
  server.handle(fingerprintRpc,cmd=>jobs.handle(cmd))
  return ()=>jobs.dispose()
}
