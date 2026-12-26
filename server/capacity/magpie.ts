import { constants } from 'node:fs'
import { open, readdir, lstat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createGunzip } from 'node:zlib'
import { createInterface } from 'node:readline'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { Identity } from '../../shared/types.ts'
import { object, rows, str, subscription, type Json } from '../accounts/auth.ts'
import type { readResponseIndex } from '../stats/index.ts'
import type { Evidence, Point, Usage } from './types.ts'

const day = 86_400_000

function defaultDirectory() {
  const xdg = process.env.XDG_CONFIG_HOME
  return join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.config'), 'magpie')
}

async function read(path: string, maxMiB: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => undefined)
  if (!file) return ''
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > maxMiB * 1024 * 1024) return ''
    return await file.readFile('utf8')
  } catch {
    return ''
  } finally {
    await file.close()
  }
}

function json(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function mail(user: string) {
  return user.toLowerCase().replace(/ · (team|business|enterprise|edu)$/, '')
}

function owners(identities: Identity[], logins: Json[]) {
  const byUser = new Map<string, string>()
  const claims = new Map<string, Set<string>>()
  const seen = new Set<string>()
  const conflict = new Set<string>()
  const entries = logins.flatMap(login => {
    const user = str(login.user)?.toLowerCase()
    if (login.agent !== 'codex' || !user) return []
    const id = str(login.id)
    for (const key of ['mail:' + mail(user), ...(id ? ['id:' + id] : [])]) {
      if (seen.has(key)) conflict.add(key)
      seen.add(key)
    }
    return id && !login.hidden ? [{ id, user, login }] : []
  })
  for (const identity of identities) {
    for (const credential of identity.credentials) {
      if (credential.kind !== 'chatgpt') continue
      const email = credential.email?.trim().toLowerCase()
      if (email) {
        const existing = claims.get(email) ?? new Set<string>()
        existing.add(identity.id)
        claims.set(email, existing)
      }
    }
  }
  for (const { id, user, login } of entries) {
    const email = mail(user)
    if (conflict.has('id:' + id) || conflict.has('mail:' + email)) continue
    // 改邮箱后 sub 可能改变。旧登录仅用于确认历史身份，不能成为可用的授权。
    const old=subscription(object(login.auth),'magpie',id)
    if (old?.chatgptUserId && old.workspaceId && !old.disabled && old.email?.toLowerCase()===email) {
      const match=identities.filter(i=>i.credentials.some(c=>!c.disabled&&c.kind==='chatgpt'&&
        c.chatgptUserId===old.chatgptUserId&&c.workspaceId===old.workspaceId))
      if (match.length===1 && (!claims.has(email) || (claims.get(email)?.size===1 && claims.get(email)?.has(match[0].id)))) {
        byUser.set(user,match[0].id)
      }
      continue
    }
    if (claims.get(email)?.size !== 1) continue
    const matches = identities.filter(identity => identity.credentials.some(c =>
      c.source === 'magpie' && c.kind === 'chatgpt' && c.gatewayIds?.includes(id)))
    if (matches.length !== 1 || !claims.get(email)?.has(matches[0].id)) continue
    const linked = matches[0].credentials.filter(c => c.source === 'magpie' && c.gatewayIds?.includes(id))
    if (linked.length !== 1 || !linked[0].workspaceId || linked[0].email?.trim().toLowerCase() !== email) continue
    byUser.set(user, matches[0].id)
  }
  return byUser
}

function time(value: unknown) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value)
    ? Date.parse(value) : NaN
}

function observations(history: Json, owners: Map<string, string>, now: number,archived=false) {
  const points = new Map<string, Point | null>()
  for (const [user, id] of owners) {
    const windows = object(history['codex|' + user])
    for (const [label, minutes] of [['7 days', 10080], ['5 hours', 300]] as const) {
      for (const point of rows(windows[label])) {
        const at = time(point.at)
        const start = time(point.start)
        const resetAt = time(point.resetsAt)
        const left = point.left
        if (!(resetAt - start === minutes * 60_000 && at >= start && at <= now && at<resetAt)) continue
        if (archived ? minutes!==10080 || at<now-28*day || resetAt>now : resetAt<=now) continue
        if (typeof left !== 'number' || !(left >= 0 && left <= 100)) continue
        const used = Math.round((100 - left) * 100) / 100
        const key = id + ':' + minutes + ':' + at
        const prior = points.get(key)
        if (prior === null || prior && (prior.used !== used || prior.resetAt !== resetAt)) points.set(key, null)
        else points.set(key, { id, at, resetAt, used, minutes })
      }
    }
  }
  return [...points.values()].filter((p): p is Point => !!p).sort((a, b) => a.at - b.at)
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : NaN
}

function requests(text: string, owners: Map<string, string>, now: number,days=7) {
  const unique = new Map<string, Usage | null>()
  for (const line of text.split('\n')) {
    if (!line || line.length > 1024 * 1024) continue
    const item = object(json(line))
    if (item.provider !== 'codex' || item.providerKeyId || item.source || item.rejected || item.handed_on
      || item.err || item.err_type || item.cache_unknown || !(count(item.status) >= 200 && count(item.status) < 300)) continue
    const startedAt = time(item.t)
    const duration = count(item.ms)
    const timed = duration > 0 && duration < 3600000
    const at = startedAt + (timed ? duration : 0)
    if (!(startedAt > now - days * day && at <= now)) continue
    const id = owners.get(str(item.providerAccount)?.toLowerCase() ?? '')
    const requestId = str(item.response_id)
    const model = str(item.model)
    if (!id || !requestId || !/^[\w.-]{1,256}$/.test(requestId) || !model || model.length > 128) continue
    if (!/^[\p{L}\p{N}][\p{L}\p{N}_./:+() -]*$/u.test(model) || /\/\/|\b(?:bearer|sk-|api[-_]?key)/i.test(model)) continue
    const cached = count(item.cache_read)
    const input = count(item.in) + cached + count(item.cache_write === undefined ? 0 : item.cache_write)
    const output = count(item.out)
    if (!Number.isSafeInteger(input + output) || input + output <= 0) continue
    const prior = unique.get(requestId)
    if (prior === null) continue
    if (prior && (prior.id !== id || prior.input !== input || prior.output !== output || prior.cached !== cached
      || prior.model !== model || prior.at !== at)) unique.set(requestId, null)
    else unique.set(requestId, { id, at, model, requestId, input, cached, output, ...(timed ? {startedAt} : {}) })
  }
  return [...unique.values()].filter((r): r is Usage => !!r).sort((a, b) => a.at - b.at)
}

export async function magpieHistory(identities: Identity[], now: number, root = defaultDirectory()): Promise<Evidence> {
  if (!identities.some(i => i.credentials.some(c => c.source === 'magpie' && c.gatewayIds?.length))) {
    return { points: [], requests: [] }
  }
  const mapping = owners(identities, rows(json(await read(join(root, 'logins.json'), 16))))
  if (!mapping.size) return { points: [], requests: [] }
  const [quota, usage] = await Promise.all([
    read(join(root, 'quota-history.json'), 16), read(join(root, 'usage.jsonl'), 64),
  ])
  return { points: observations(object(json(quota)), mapping, now), requests: requests(usage, mapping, now) }
}

type Index=Awaited<ReturnType<typeof readResponseIndex>>
const files = new Map<string,{signature:string;rows:Promise<Usage[]>}>()

async function archivedRows(path:string, mapping:Map<string,string>,now:number,compressed:boolean) {
  const stat=await lstat(path).catch(()=>null)
  if(!stat?.isFile()||stat.size>64*1024*1024||stat.mtimeMs<now-366*day)return []
  const signature=createHash('sha256').update(JSON.stringify([stat.ino,stat.size,stat.mtimeMs,[...mapping]])).digest('hex')
  const previous=files.get(path)
  if(previous?.signature===signature)return previous.rows
  const load=async()=>{
    if(!compressed)return requests(await read(path,64),mapping,now,365)
    const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    const stream=handle.createReadStream({autoClose:false})
    const unzip=createGunzip()
    stream.on('error',e=>unzip.destroy(e))
    const lines=createInterface({input:stream.pipe(unzip),crlfDelay:Infinity})
    const rows:Usage[]=[]
    let bytes=0
    try {
      for await(const line of lines) {
        bytes+=line.length
        if(bytes>128*1024*1024) return []
        if(line.includes('providerAccount'))rows.push(...requests(line,mapping,now,365))
      }
      return rows
    }finally{
      lines.close()
      stream.destroy()
      unzip.destroy()
      await handle.close()
    }
  }
  const pending=load().catch(()=>{files.delete(path);return []})
  files.set(path,{signature,rows:pending})
  return pending
}

export async function magpieArchive(identities:Identity[],actual:Index,now:number,root=defaultDirectory()) {
  const verified=new Map<string,string>()
  const logins=rows(json(await read(join(root,'logins.json'),16)))
  const mapping=owners(identities,logins)
  if(!mapping.size||!actual.size)return {verified,points:[]}
  const dir=join(root,'usage-archive')
  const paths=(await lstat(dir).catch(()=>null))?.isDirectory()
    ? (await readdir(dir)).filter(name=>/^usage-\d+\.jsonl\.gz$/.test(name)).map(name=>join(dir,name)) : []
  paths.push(join(root,'usage.jsonl'))
  for(const path of paths) {
    for(const r of await archivedRows(path,mapping,now,path.endsWith('.gz'))) {
      const native=actual.get(r.requestId)
      if(!native || native.at>now||native.at<now-365*day) continue
      const key=createHash('sha256').update(r.requestId).digest('hex')
      const same=Math.abs(native.at-r.at)<=60000 && native.input===r.input &&
        native.cached===r.cached && native.output===r.output
      verified.set(key,same&&(!verified.has(key)||verified.get(key)===r.id)?r.id:'')
    }
  }
  const history=object(json(await read(join(root,'quota-history.json'),16)))
  const points=observations(history,mapping,now,true)
  const plans=new Map<string,string>()
  for(const entry of logins) {
    const user=str(entry.user)?.toLowerCase()
    const id=user&&mapping.get(user)
    if(!id)continue
    const p=subscription(object(entry.auth),'magpie','history')?.plan
    if(p)plans.set(id,plans.has(id)&&plans.get(id)!==p?'':p)
  }
  for(const point of points) point.plan=plans.get(point.id)||undefined
  return {verified,points}
}
