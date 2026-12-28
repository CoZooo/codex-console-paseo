import type { IncomingMessage } from 'node:http'
import { validModel } from '../../shared/pricing.ts'
import { object, rows, type Json } from '../accounts/auth.ts'

export type Protocol='responses'|'chat_completions'|'messages'

export function makeBody(protocol:Protocol,model:string,prompt:string,effort:string,official:boolean) {
  const messages=[{role:'user',content:prompt}]
  const reason=effort && effort!=='default'
  if (protocol==='responses') return {
    model,input:messages,stream:true,store:false,
    ...(official ? {instructions:''} : {}),
    ...(reason ? {reasoning:{effort}} : {}),
  }
  if (protocol==='messages') return {
    model,messages,stream:true,max_tokens:8192,
    ...(effort==='none' ? {thinking:{type:'disabled'}} : reason ? {thinking:{type:'adaptive'},output_config:{effort}} : {}),
  }
  return {
    model,messages,stream:true,stream_options:{include_usage:true},
    ...(reason ? {reasoning_effort:effort} : {}),
  }
}

type Reply={text:string; model?:string; input?:number; output?:number; routedProvider?:string; routedModel?:string}

function routeName(header:string|string[]|undefined) {
  if (typeof header!=='string' || !header || header.length>512) return
  const value=Buffer.from(header,'latin1').toString('utf8')
  if (validModel(value) && !value.includes('\ufffd')) return value
}
class Rejected extends Error {}

function failure(status:number,code:unknown='') {
  if (status===401 || status===403 || code==='invalid_api_key' || code==='authentication_error') return 'auth'
  if (status===429 || code==='rate_limit_error' || code==='rate_limit_exceeded' ||
      code==='usage_limit_reached' || code==='insufficient_quota') return 'rateLimit'
  if (status===408 || status===504 || code==='timeout') return 'timeout'
  if (code==='content_filter' || code==='refusal') return 'refused'
  if (code==='model_not_found' || code==='unsupported_model' || code==='model_not_supported' ||
      [400,404,405,415,422].includes(status)) return 'unsupported'
  return status>=500 ? 'network' : 'invalidReply'
}

function metadata(reply:Reply,data:Json) {
  if (typeof data.model==='string' && validModel(data.model)) reply.model=data.model
  const usage=object(data.usage)
  const input=usage.input_tokens ?? usage.prompt_tokens
  const output=usage.output_tokens ?? usage.completion_tokens
  if (typeof input==='number' && Number.isSafeInteger(input) && input>=0) reply.input=input
  if (typeof output==='number' && Number.isSafeInteger(output) && output>=0) reply.output=output
}

function string(value:unknown) {
  return typeof value==='string' ? value : ''
}

function content(value:unknown) {
  if (typeof value==='string') return value
  return rows(value).map(block=>{
    if (block.type==='refusal') throw new Rejected('refused')
    return block.type==='output_text' || block.type==='text' ? string(block.text) : ''
  }).join('')
}

function finalOutput(data:Json) {
  const messages=rows(data.output).filter(item=>item.type==='message' && (!item.role || item.role==='assistant'))
  return messages.map(item=>content(item.content)).join('') || string(data.output_text)
}

export async function readSample(response:IncomingMessage,signal:AbortSignal,onText:(text:string)=>void):Promise<Reply> {
  const reply:Reply={text:''}
  const provider=routeName(response.headers['x-magpie-provider'])
  const model=routeName(response.headers['x-magpie-model'])
  if (provider) reply.routedProvider=provider
  if (model) reply.routedModel=model
  let finish='', terminal=false, protocol:Protocol|undefined
  const choose=(value:Protocol)=>{
    if (protocol && protocol!==value) throw new Rejected('invalidReply')
    protocol=value
  }
  const emit=(text:string,replace=false)=>{
    if (!text || (replace && text===reply.text)) return
    reply.text=replace ? text : reply.text+text
    if (reply.text.length>32768) throw new Rejected('invalidReply')
    onText(reply.text)
  }
  const accept=(payload:string,event='',stream=true)=>{
    if (payload.trim()==='[DONE]') {
      if (protocol!=='chat_completions') throw new Rejected('invalidReply')
      terminal=true
      return
    }
    let data:Json
    try {data=object(JSON.parse(payload))} catch {throw new Rejected('invalidReply')}
    const type=string(data.type)||event
    const nested=object(data.response)
    if (data.error || nested.error || type==='error' || type==='response.failed') {
      const error=object(data.error ?? nested.error ?? data)
      throw new Rejected(failure(200,error.code ?? error.type))
    }
    metadata(reply,data)
    if (Array.isArray(data.choices)) {
      choose('chat_completions')
      const choices=rows(data.choices)
      const choice=choices.find(c=>c.index===0) ?? choices.find(c=>c.index==null)
      if (!choice) return
      const msg=object(choice.delta ?? choice.message)
      if (msg.refusal) throw new Rejected('refused')
      emit(content(msg.content),!!choice.message)
      finish=string(choice.finish_reason)||finish
    } else if (type.startsWith('response.') || type==='response' || data.output || data.output_text) {
      choose('responses')
      metadata(reply,nested)
      if (type.startsWith('response.refusal')) throw new Rejected('refused')
      if (type==='response.incomplete') throw new Rejected('invalidReply')
      if (type==='response.output_text.delta') emit(string(data.delta))
      if (type==='response.output_text.done' && !reply.text) emit(string(data.text))
      if (type==='response.output_item.done' && !reply.text) emit(finalOutput({output:[data.item]}))
      if (type==='response.completed' || !stream) {
        const whole=type==='response.completed' ? nested : data
        finish=string(whole.status) || (type==='response.completed' ? 'completed' : '')
        // 完成帧可能带有所有增量拼接后的全文，只替换，不重复追加。
        emit(finalOutput(whole),true)
        terminal=true
      }
    } else if (type.startsWith('message') || type.startsWith('content_block') || data.content) {
      choose('messages')
      const delta=object(data.delta)
      if (!stream) {
        emit(content(data.content))
        finish=string(data.stop_reason)
      } else if (type==='message_start') metadata(reply,object(data.message))
      else if (type==='content_block_start') emit(content([data.content_block]))
      else if (type==='content_block_delta' && delta.type==='text_delta') emit(string(delta.text))
      else if (type==='message_delta') finish=string(delta.stop_reason)||finish
      else if (type==='message_stop') terminal=true
    }
    if (finish==='refusal' || finish==='content_filter') throw new Rejected('refused')
  }
  const frame=(raw:string)=>{
    const lines=raw.split(/\r\n|\r|\n/)
    const data=lines.filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n')
    if (data.trim()) accept(data,lines.find(l=>l.startsWith('event:'))?.slice(6).trim())
  }
  const stop=()=>response.destroy()
  signal.addEventListener('abort',stop,{once:true})
  try {
    signal.throwIfAborted()
    const status=response.statusCode ?? 0
    if (status<200 || status>=300) throw new Rejected(failure(status))
    const stream=response.headers['content-type']?.toLowerCase().includes('text/event-stream')
    const decoder=new TextDecoder('utf-8',{fatal:true})
    let size=0,buffer=''
    for await (const chunk of response) {
      const bytes=typeof chunk==='string'?Buffer.from(chunk):chunk
      size+=bytes.length
      if (size>4*1024*1024) throw new Rejected('invalidReply')
      buffer+=decoder.decode(bytes,{stream:true})
      if (!stream) continue
      let boundary:RegExpExecArray|null
      while (!terminal && (boundary=/\r\n\r\n|\n\n|\r\r/.exec(buffer))) {
        frame(buffer.slice(0,boundary.index))
        buffer=buffer.slice(boundary.index+boundary[0].length)
      }
      if (terminal) break
      if (buffer.length>256*1024) throw new Rejected('invalidReply')
    }
    if (!terminal) {
      buffer+=decoder.decode()
      if (stream) frame(buffer)
      else accept(buffer,'',false)
    }
    signal.throwIfAborted()
    // 部分网关省略 [DONE]；仅在正常读到流末尾且有明确的 stop 时接受。
    const end=protocol==='responses'?'completed':protocol==='messages'?'end_turn':'stop'
    if (!reply.text.trim() || !protocol || finish!==end ||
        stream && !terminal && protocol!=='chat_completions') throw new Rejected('invalidReply')
    return reply
  } catch (error) {
    if (signal.aborted) throw Error(signal.reason?.name==='TimeoutError'?'timeout':'cancelled')
    if (error instanceof Rejected) throw error
    throw Error(error instanceof TypeError?'invalidReply':'network')
  } finally {
    signal.removeEventListener('abort',stop)
    if (!response.destroyed) response.destroy()
  }
}
