import { message } from './messages.ts'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { request, validateHeaderName, validateHeaderValue, type IncomingMessage } from 'node:http'
import { connect } from 'node:tls'
import { isIP } from 'node:net'

export type Proxy = { host: string; port: number }
export type Route = {
  host: 'chatgpt.com' | 'api.openai.com'
  path: string
  headers: Record<string, string>
  body?: Buffer
  signal?: AbortSignal
}

export function parseProxy(text: string): Proxy | null {
  const field = (key: string) => new RegExp('^\\s*' + key + '\\s*:\\s*(\\S+)\\s*$', 'm').exec(text)?.[1]
  if (field('ProxyAutoConfigEnable') === '1' || field('ProxyAutoDiscoveryEnable') === '1') return null
  if (field('HTTPSEnable') !== '1') return null
  const host = field('HTTPSProxy')
  const port = Number(field('HTTPSPort'))
  if (!host || (!isIP(host) && !/^[a-zA-Z0-9.-]+$/.test(host))) return null
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  return {host, port}
}

export function proxyHost({host, port}: Proxy) {
  return (isIP(host) === 6 ? '[' + host + ']' : host) + ':' + port
}

export async function systemProxy(): Promise<Proxy | null> {
  if (process.platform !== 'darwin') return null
  try {
    const {stdout} = await promisify(execFile)('/usr/sbin/scutil', ['--proxy'], {timeout: 2500})
    return parseProxy(stdout)
  } catch {
    return null
  }
}

export async function viaProxy(route: Route, resolve = systemProxy): Promise<IncomingMessage> {
  if (route.host !== 'chatgpt.com' && route.host !== 'api.openai.com') throw new Error(message('invalidPath'))
  if (!/^\/[\w/.-]+$/.test(route.path)) throw new Error(message('invalidPath'))
  return tunnelRequest(route,resolve)
}

export async function dubiasFile(file:'bank'|'detector'|'revision'|'tree',revision:string,proxy:Proxy,signal:AbortSignal) {
  if (file!=='revision' && !/^[a-f0-9]{40}$/.test(revision)) throw Error('invalidBank')
  const api=file==='revision'||file==='tree'
  const host=api?'api.github.com':'raw.githubusercontent.com'
  const path=file==='revision'?'/repos/Ikaleio/dubias/commits/main':
    file==='tree'?'/repos/Ikaleio/dubias/git/trees/'+revision+'?recursive=1':
    '/Ikaleio/dubias/'+revision+'/data/'+(file==='bank'?'unified_bank.json':'shared_detector.bin')
  const limit={revision:1,tree:6,bank:64,detector:48}[file]*1024*1024
  const headers={'User-Agent':'Codex-Console',Accept:file==='revision'?'application/vnd.github.sha':'*/*'}
  const response=await tunnelRequest({host,path,headers,signal},async()=>proxy)
  if (response.statusCode!==200 || Number(response.headers['content-length'])>limit) {
    response.destroy()
    throw Error('download')
  }
  return readBody(response,limit)
}

// 本机网关只接受本机代理隧道；不把回环地址或认证信息交给远程代理。
export function localGateway(proxy:Proxy,port:number,path:string,headers:Record<string,string>,signal:AbortSignal,body?:Buffer) {
  if (!['127.0.0.1','localhost','::1'].includes(proxy.host) || !Number.isInteger(port) || port<1024 ||
      port>65535 || port===proxy.port || !/^\/(?:gw\/codex\/)?v1\/(?:models|responses|chat\/completions|messages|magpie\/quotas\?kept=1)$/.test(path)) {
    throw Error('proxy')
  }
  for (const [name,value] of Object.entries(headers)) {
    validateHeaderName(name)
    validateHeaderValue(name,value)
  }
  const target='127.0.0.1:'+port
  return new Promise<IncomingMessage>((resolve,reject)=>{
    const tunnel=request({hostname:proxy.host,port:proxy.port,method:'CONNECT',path:target,headers:{Host:target},agent:false,signal})
    tunnel.setTimeout(8000,()=>tunnel.destroy(Error('timeout')))
    tunnel.on('error',reject)
    tunnel.once('connect',(reply,socket,head)=>{
      if (reply.statusCode!==200 || head.length || signal.aborted) {
        socket.destroy()
        reject(Error('proxy'))
        return
      }
      socket.setTimeout(0)
      const upstream=request({hostname:'127.0.0.1',port,path,method:body?'POST':'GET',signal,
        createConnection:()=>socket,headers:{...headers,Host:target,Connection:'close','Accept-Encoding':'identity',
          ...(body?{'Content-Length':String(body.length)}:{})}},resolve)
      upstream.on('error',e=>{socket.destroy();reject(e)})
      upstream.end(body)
    })
    tunnel.end()
  })
}

export const resetEndpoints = {
  status: ['codex-resets.com','/api/v1/status'],
  resets: ['codex-resets.com','/api/v1/resets?limit=100'],
  forecast: ['codex-reset.com','/api/forecast'],
  timeline: ['codex-reset.com','/api/timeline'],
  feed: ['codex-reset.com','/api/feed'],
  service: ['codex-reset.com','/api/status-history'],
} as const

// 公共数据源只接受固定路径的匿名 GET，不能沿用订阅请求的凭据。
export async function resetFeed(key:keyof typeof resetEndpoints, proxy:Proxy, signal:AbortSignal):Promise<unknown> {
  const [host,path] = resetEndpoints[key]
  return JSON.parse(await publicText(host,path,proxy,signal,1_500_000))
}

const site='codexradar.com'
const speed='speed-api.codexradar.com'
const prefix='/api/agent-speed/public/'
const radarEndpoints={
  benchmarks:[site,'/'],
  alerts:[site,'/api/radar-insights'],
  trends:[site,'/data/intelligence-trends.json'],
  progress:[site,'/api/iq-progress/current'],
  ratings:[site,'/api/model-ratings?view=public&window=7d'],
  daily:[site,'/api/model-ratings?view=public'],
  speed:[speed,prefix+'models?window=5m&source=all'],
  curves:[speed,prefix+'curves?window=24h'],
  modes:[speed,prefix+'codex-mode-speed-7d?include=astra63'],
  usage:[speed,prefix+'overview-live?include=all'],
  quotas:[speed,prefix+'quota-estimates'],
  history:[site,'/api/pro-weekly-history?method=weighted_mean'],
} as const

export async function radarFeed(key:keyof typeof radarEndpoints,proxy:Proxy,signal:AbortSignal):Promise<unknown> {
  const [host,path]=radarEndpoints[key]
  const large=key==='benchmarks'||key==='trends'
  const source=await publicText(host,path,proxy,signal,large?8_000_000:1_500_000,key==='benchmarks')
  return key==='benchmarks'?source:JSON.parse(source)
}

async function publicText(host:string,path:string,proxy:Proxy,signal:AbortSignal,limit:number,html=false) {
  const response = await tunnelRequest({host,path,headers:{Accept:html?'text/html':'application/json'},signal},async()=>proxy)
  if (response.statusCode !== 200) {
    response.destroy()
    throw Error(String(response.statusCode))
  }
  return (await readBody(response,limit)).toString('utf8')
}

async function tunnelRequest(route: Omit<Route,'host'> & {host:string}, resolve:typeof systemProxy):Promise<IncomingMessage> {
  const proxy = await resolve()
  if (!proxy) throw new Error(message('noProxy'))
  const {host, path, headers, body, signal} = route
  for (const [name, value] of Object.entries(headers)) {
    validateHeaderName(name)
    validateHeaderValue(name, value)
  }
  const target = host + ':443'
  return new Promise((resolveResponse, reject) => {
    const tunnel = request({
      hostname: proxy.host, port: proxy.port, method: 'CONNECT',
      path: target, agent: false, headers: {Host: target}, signal,
    })
    const deadline = setTimeout(() => tunnel.destroy(new Error(message('timeout'))), 10000)
    tunnel.on('error', error => {
      clearTimeout(deadline)
      reject(error)
    })
    tunnel.once('connect', (response, socket, head) => {
      clearTimeout(deadline)
      if (response.statusCode !== 200 || head.length || signal?.aborted) {
        socket.destroy()
        reject(new Error(message('tunnel')))
        return
      }
      const tls = connect({
        socket, servername: host, rejectUnauthorized: true, ALPNProtocols: ['http/1.1'],
      })
      tls.on('error', reject)
      const upstream = request({
        hostname: host, port: 443, path, method: body ? 'POST' : 'GET', signal,
        createConnection: () => tls,
        headers: {
          ...headers, Host: host, 'Accept-Encoding': 'identity', Connection: 'close',
          ...(body ? {'Content-Length': String(body.length)} : {}),
        },
      }, resolveResponse)
      upstream.on('error', error => {
        tls.destroy()
        reject(error)
      })
      upstream.setTimeout(body ? 180000 : 12000, () => upstream.destroy(new Error(message('requestTimeout'))))
      upstream.end(body)
    })
    tunnel.end()
  })
}

export async function readBody(stream: AsyncIterable<Buffer>, limit: number) {
  let size = 0
  const chunks: Buffer[] = []
  for await (const data of stream) {
    size += data.length
    if (size > limit) throw new Error(message('size'))
    chunks.push(data)
  }
  return Buffer.concat(chunks)
}
