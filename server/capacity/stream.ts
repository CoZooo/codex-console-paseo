import { Transform } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import type { IncomingHttpHeaders } from 'node:http'
import type { Evidence } from './types.ts'
import { quotaWindows } from '../../shared/quota.ts'

export function sampleResponse(id:string,startedAt:number,headers:IncomingHttpHeaders,record:(data:Evidence)=>void,onLimit?:()=>void) {
  const points = ['primary','secondary'].flatMap(window=>{
    const prefix = 'x-codex-' + window
    const minutes = Number(headers[prefix+'-window-minutes'])
    const used = Number(headers[prefix+'-used-percent'])
    const resetAt = Number(headers[prefix+'-reset-at'])*1000
    if (![300,10080].includes(minutes) || !(used>=0 && used<=100) || !(resetAt > startedAt)) return []
    return [{id,at:Date.now(),minutes,used,resetAt}]
  })
  if (points.length) record({points,requests:[]})
  const decoder = new StringDecoder('utf8')
  let partial = ''
  let discard = false
  const parse = (line:string)=>{
    if (!line.startsWith('data:') || !/response\.(completed|failed)|"error"|codex\.rate_limits/.test(line)) return
    try {
      const event = JSON.parse(line.slice(5))
      if (event.type==='codex.rate_limits') {
        if (event.limit_id && event.limit_id!=='codex') return
        const at=Date.now()
        const rawPlan=event.rate_limits?.plan_type??event.plan_type
        const plan=typeof rawPlan==='string' && /^[a-z0-9_-]{1,48}$/i.test(rawPlan)?rawPlan.toLowerCase():undefined
        const points=quotaWindows(plan,[event.rate_limits?.primary,event.rate_limits?.secondary].flatMap(w=>{
          const minutes=w?.window_minutes
          const used=w?.used_percent
          const resetAt=w?.resets_at*1000
          if (![300,10080].includes(minutes)||typeof used!=='number'||!(used>=0&&used<=100)||
              !Number.isSafeInteger(resetAt)||resetAt<=at||resetAt-at>minutes*60000+5000) return []
          return [{id,at,minutes,used,resetAt,...(plan?{plan}:{})}]
        }))
        if(points.length)record({points,requests:[]})
        return
      }
      if (event.type==='response.failed' || event.type==='error') {
        const error = event.response?.error ?? event.error ?? event
        if (['rate_limit_exceeded','usage_limit_reached','insufficient_quota'].includes(error.code ?? error.type)) onLimit?.()
        return
      }
      if (event.type !== 'response.completed') return
      const {id:requestId,model,usage} = event.response
      if (typeof requestId!=='string' || !requestId || typeof model !== 'string' || !/^[\w./:+-]{1,128}$/.test(model)) return
      const input = usage.input_tokens, output = usage.output_tokens
      const cached = usage.input_tokens_details?.cached_tokens ?? 0
      if (![input,output,cached].every(n=>Number.isSafeInteger(n)&&n>=0) || cached>input) return
      record({points:[],requests:[{id,requestId,at:Date.now(),startedAt,model,input,cached,output}]})
    } catch { return }
  }
  return new Transform({
    transform(chunk,_encoding,done) {
      const lines = decoder.write(chunk).split('\n')
      for (let i=0;i<lines.length;i++) {
        if (!discard) partial += lines[i]
        if (partial.length > 4*1024*1024) { discard=true; partial='' }
        if (i<lines.length-1) {
          if (!discard) parse(partial)
          partial=''
          discard=false
        }
      }
      done(null,chunk)
    },
    flush(done) {
      if (!discard) parse(partial + decoder.end())
      done()
    },
  })
}
