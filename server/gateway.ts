import { message } from './messages.ts'
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { authHeaders } from './quota.ts'
import { readBody, viaProxy } from './proxy.ts'
import { Directory } from './routing.ts'
import { sampleResponse } from './capacity/stream.ts'
import type { Credential, Dashboard } from '../shared/types.ts'

export type Binding = {
  agent: string
  choice?: string | null
  active?: string
  turn?: string | null
  sent?:boolean
  workspaceId?:string|null
  workspaceChoice?:string|null
  onRoute?:(event:Dashboard['events'][number])=>void
  generation?:number
  turnId?:string|null
  recovery?:boolean
  resumeWith?:string
  model?:string
  failure?:string
}

function requestModel(body:Buffer) {
  try {
    const model = JSON.parse(body.toString('utf8')).model
    if (typeof model==='string' && /^[\w./:+-]{1,180}$/.test(model)) return model
  } catch { return }
}

async function modelRejected(response:IncomingMessage) {
  try {
    const data=JSON.parse((await readBody(response,65536)).toString('utf8'))
    return ['model_not_found','unsupported_model','model_not_available','model_not_allowed','model_not_supported']
      .includes(data?.error?.code??data?.error?.type)
  } catch { return false }
}

function fail(out: ServerResponse, code: number, message: string) {
  if (out.headersSent) return out.destroy()
  out.writeHead(code, {'content-type': 'application/json'}).end(JSON.stringify({error:{message, type:'request_failed'}}))
}

function endpoint(login: Credential, suffix: string) {
  return login.kind === 'chatgpt'
    ? {host:'chatgpt.com' as const, path:'/backend-api/codex' + suffix}
    : {host:'api.openai.com' as const, path:'/v1' + suffix}
}

function headersFor(req: IncomingMessage, login: Credential) {
  const headers: Record<string,string> = {
    ...authHeaders(login), 'Content-Type':'application/json',
    Accept: req.headers.accept || 'text/event-stream',
  }
  for (const name of ['user-agent','originator','session_id','conversation_id','openai-beta',
    'x-codex-turn-metadata','x-codex-turn-state','x-codex-beta-features','x-client-request-id']) {
    const value = req.headers[name]
    if (typeof value === 'string') headers[name] = value
  }
  return headers
}

export class Gateway {
  private server = createServer((req, res) => {
    void this.handle(req,res).catch(() => fail(res,502,message('proxyFailed')))
  })
  private leases = new Map<string, Binding>()
  private starting?: Promise<number>
  private directory: Directory
  private send: typeof viaProxy
  defaultId: string | null = null
  rotation = false
  events:Dashboard['events'] = []

  private log(agent:string,reason:string,from?:string,to?:string) {
    const event = {agent,reason,time:Date.now(),from,to}
    this.events.unshift(event)
    this.forAgent(agent)?.onRoute?.(event)
    this.events.length = Math.min(50,this.events.length)
  }

  constructor(directory: Directory, send = viaProxy) {
    this.directory = directory
    this.send = send
  }

  private listen() {
    this.starting ??= new Promise<number>((resolve,reject) => {
      this.server.once('error',reject)
      this.server.listen(0,'127.0.0.1',() => {
        const address = this.server.address()
        if (!address || typeof address === 'string') return reject(new Error(message('bind')))
        resolve(address.port)
      })
    })
    return this.starting
  }

  forAgent(agent: string) {
    return [...this.leases.values()].find(b => b.agent === agent)
  }

  target(binding: Binding) {
    if (binding.choice !== undefined) return binding.choice
    if (binding.workspaceChoice !== undefined) return binding.workspaceChoice
    return this.defaultId
  }

  applyWorkspace(id:string,choice?:string|null) {
    for (const b of this.leases.values()) if (b.workspaceId === id) b.workspaceChoice = choice
  }

  async bind(agent: string, choice?: string | null) {
    const port = await this.listen()
    this.release(agent)
    const secret = randomBytes(32).toString('hex')
    this.leases.set('Bearer ' + secret, {agent, choice})
    return {port,secret}
  }

  release(agent: string) {
    for (const [key,binding] of this.leases) if (binding.agent === agent) this.leases.delete(key)
  }

  stop() {
    this.rotation = false
    this.leases.clear()
  }

  close() {
    this.stop()
    this.server.close()
    this.server.closeAllConnections()
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const binding = this.leases.get(req.headers.authorization ?? '')
    if (!binding || req.headers.origin || req.headers['sec-fetch-mode']) return fail(res,403,message('invalidLease'))
    if (req.method !== 'POST' || !['/v1/responses','/v1/responses/compact'].includes(req.url ?? '')) {
      return fail(res,404,message('route'))
    }
    if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') {
      return fail(res,415,message('compression'))
    }
    const abort = new AbortController()
    res.on('close', () => abort.abort())
    const body = await readBody(req, 64 * 1024 * 1024)
    const model = requestModel(body)
    binding.model = model
    const {identities, accounts} = await this.directory.snapshot()
    const choice = binding.turn !== undefined ? binding.turn : this.target(binding)
    const pinned = choice ?? (!this.rotation ? binding.active : undefined)
    const candidates = pinned ? accounts.filter(a => a.id === pinned && a.status === 'ready')
      : this.rotation ? this.directory.candidates(accounts,binding.resumeWith??binding.active,binding.sent||!!binding.resumeWith,model) : []
    let previous = binding.active
    let temporaryFallback=false
    let rejection:number|undefined
    binding.failure=undefined
    for (const candidate of candidates) {
      if (!pinned && !this.rotation) break
      const lastAttempt=temporaryFallback
      const identity = identities.find(i => i.id === candidate.id)!
      for (const login of this.directory.grants(identity)) {
        if (abort.signal.aborted || !this.leases.has(req.headers.authorization!)) return fail(res,403,message('stopped'))
        if (!pinned && !this.rotation) return fail(res,409,message('choose'))
        const startedAt = Date.now()
        const route = {
          ...endpoint(login,req.url!.slice(3)), headers:headersFor(req,login), body, signal:abort.signal,
        }
        let response = await this.send(route)
        const status = response.statusCode ?? 0
        const pause = Number(response.headers['retry-after'] ?? 0)
        if (!lastAttempt && this.directory.prefs?.workflow.retry && ((status===429 && pause<=2) || [502,503,504].includes(status))) {
          response.destroy()
          this.log(binding.agent,'retry',candidate.id)
          await delay(Math.max(350,Math.min(2000,pause*1000 || 0)),undefined,{signal:abort.signal})
          if (!this.leases.has(req.headers.authorization!) || (!pinned && !this.rotation)) return fail(res,409,message('stopped'))
          response = await this.send(route)
        }
        const code = response.statusCode ?? 502
        if (!pinned && model && [400,403,404].includes(code) && await modelRejected(response)) {
          this.directory.unsupported(candidate.id,model)
          rejection=code
          previous=candidate.id
          break
        }
        if (!pinned && !lastAttempt && this.directory.prefs?.workflow.retry && [502,503,504].includes(code)) {
          response.destroy()
          temporaryFallback=true
          rejection=code
          previous=candidate.id
          break
        }
        if (code === 401) {
          binding.failure = candidate.id
          response.destroy()
          this.log(binding.agent,'loginFailed',candidate.id)
          this.directory.reject(login)
          continue
        }
        if (code === 429) {
          binding.failure = candidate.id
          const seconds = Number(response.headers['retry-after'])
          this.directory.limit(candidate.id, Number.isFinite(seconds) ? seconds : 60)
          this.log(binding.agent,'cooldown',candidate.id)
          previous = candidate.id
          response.destroy()
          break
        }
        if (code < 200 || code >= 300) {
          response.destroy()
          return fail(res,code >= 400 ? code : 502,message('rejected',String(code)))
        }
        if (previous !== candidate.id) {
          this.log(binding.agent,pinned ? 'fixed' : previous ? 'changed' : 'auto',previous,candidate.id)
        }
        binding.active = candidate.id
        binding.resumeWith = undefined
        binding.failure = undefined
        binding.sent = true
        for (const h of ['content-type','x-codex-turn-state','x-request-id','openai-processing-ms',
          'x-codex-primary-used-percent','x-codex-secondary-used-percent','x-codex-primary-window-minutes',
          'x-codex-secondary-window-minutes','x-codex-primary-reset-at','x-codex-secondary-reset-at']) {
          const value = response.headers[h]
          if (value) res.setHeader(h, value)
        }
        res.writeHead(code,{'cache-control':'no-store'})
        const history = this.directory.history
        if (history) {
          const samples = sampleResponse(candidate.id,startedAt,response.headers,data=>history.observe(data),()=>{
            if (binding.active !== candidate.id) return
            binding.failure=candidate.id
            this.directory.limit(candidate.id,60)
            this.log(binding.agent,'cooldown',candidate.id)
          })
          await pipeline(response,samples,res)
        } else await pipeline(response,res)
        return
      }
      if (lastAttempt) break
    }
    if (rejection) {
      binding.failure=undefined
      return fail(res,rejection,message('rejected',String(rejection)))
    }
    fail(res,409,pinned ? message('switch') : !this.rotation
      ? message('choose') : message('noAccounts'))
  }
}
