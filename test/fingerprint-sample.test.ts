import assert from 'node:assert/strict'
import type { IncomingMessage } from 'node:http'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { makeBody, readSample } from '../server/fingerprint/sample.ts'

const signal=new AbortController().signal
const noop=()=>{}
const frame=(data:object)=>'data: '+JSON.stringify(data)+'\r\n\r\n'
const output=(text:string)=>({type:'message',content:[{type:'output_text',text}]})
function response(body:string,stream=true,status=200,size=7) {
  const bytes=Buffer.from(body)
  const chunks=Array.from({length:Math.ceil(bytes.length/size)},(_,i)=>bytes.subarray(i*size,(i+1)*size))
  return Object.assign(Readable.from(chunks),{
    statusCode:status,headers:{'content-type':stream?'text/event-stream; charset=utf-8':'application/json'},
  }) as unknown as IncomingMessage
}

test('challenge requests keep the selected route and use the protocol’s native effort fields',()=>{
  const model='route/test'
  const user=[{role:'user',content:'probe'}]
  const request=(protocol:Parameters<typeof makeBody>[0],effort='default',direct=false)=>
    makeBody(protocol,model,'probe',effort,direct)
  assert.deepEqual(request('responses','default',true),{model,stream:true,store:false,instructions:'',input:user})
  assert.deepEqual(request('responses','low'),{model,stream:true,store:false,input:user,reasoning:{effort:'low'}})
  assert.deepEqual(request('chat_completions','medium'),{
    model,messages:user,stream:true,stream_options:{include_usage:true},reasoning_effort:'medium',
  })
  assert.deepEqual(request('messages','high'),{
    model,messages:user,stream:true,max_tokens:8192,thinking:{type:'adaptive'},output_config:{effort:'high'},
  })
  for (const effort of ['max','ultra']) {
    assert.deepEqual(request('responses',effort,true),{model,stream:true,store:false,instructions:'',input:user,reasoning:{effort}})
    assert.deepEqual(request('chat_completions',effort),{
      model,messages:user,stream:true,stream_options:{include_usage:true},reasoning_effort:effort,
    })
    assert.deepEqual(request('messages',effort),{
      model,messages:user,stream:true,max_tokens:8192,thinking:{type:'adaptive'},output_config:{effort},
    })
  }
  assert.deepEqual(request('messages','none'),{
    model,messages:user,stream:true,max_tokens:8192,thinking:{type:'disabled'},
  })
})

test('Responses emits only visible text when deltas, message and completed events repeat it',async()=>{
  const answer='1，2，3'
  const changes:string[]=[]
  const body=': keepalive\r\n\r\n'+[
    {type:'response.created',response:{model:'route/model'}},
    {type:'response.reasoning_text.delta',delta:'999'},
    {type:'response.output_text.delta',delta:'1，'},
    {type:'response.output_text.delta',delta:'2，3'},
    {type:'response.output_text.done',text:answer},
    {type:'response.output_item.done',item:output(answer)},
    {type:'response.completed',response:{output:[output(answer)],status:'completed',usage:{input_tokens:9,output_tokens:11}}},
  ].map(frame).join('')
  const r=await readSample(response(body,true,200,1),signal,s=>changes.push(s))
  assert.deepEqual(r,{text:answer,model:'route/model',input:9,output:11})
  assert.deepEqual(changes,['1，',answer])
  const fallback=frame({type:'response.output_item.done',item:output(answer)})+frame({type:'response.completed'})
  assert.equal((await readSample(response(fallback),signal,noop)).text,answer)
})

test('Messages retains split usage while skipping thinking, and Chat accepts clean stop without [DONE]',async()=>{
  const body=[
    {type:'message_start',message:{model:'test-a',usage:{input_tokens:100,output_tokens:0}}},
    {type:'content_block_delta',delta:{type:'thinking_delta',text:'99'}},
    {type:'content_block_start',content_block:{type:'text',text:'1,'}},
    {type:'content_block_delta',delta:{type:'text_delta',text:'2'}},
    {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:4}},
    {type:'message_stop'},
  ].map(frame).join('')
  assert.deepEqual(await readSample(response(body),signal,noop),{text:'1,2',model:'test-a',input:100,output:4})
  const chat=frame({choices:[{index:1,delta:{content:'99'}},{index:0,delta:{content:'3 8',reasoning_content:'99'}}]})+
    frame({choices:[{index:0,delta:{},finish_reason:'stop'}]})+frame({usage:{prompt_tokens:30,completion_tokens:5},choices:[]})
  assert.deepEqual(await readSample(response(chat),signal,noop),{text:'3 8',input:30,output:5})
  const noFinish=frame({choices:[{delta:{content:'3 8'}}]})+'data: [DONE]\n\n'
  await assert.rejects(readSample(response(noFinish),signal,noop),{message:'invalidReply'})
})

test('non-streaming gateways extract only completed text and discard unsafe model labels',async()=>{
  for (const body of [
    {choices:[{message:{content:'3 7'},finish_reason:'stop'}]},
    {type:'message',content:[{type:'thinking',text:'18'},{type:'text',text:'3 7'}],stop_reason:'end_turn'},
    {output:[{type:'reasoning',content:[{type:'text',text:'38'}]},output('3 7')],status:'completed'},
  ]) {
    const data=response(JSON.stringify({...body,model:'invalid\nlabel'}),false)
    assert.deepEqual(await readSample(data,signal,noop),{text:'3 7'})
  }
})

test('incomplete, oversized and rejected responses return only safe retry codes',async()=>{
  const delta=frame({type:'response.output_text.delta',delta:'1,2,3'})
  const errors:[IncomingMessage,string][]=[
    [response('private text',false,401),'auth'],
    [response('private text',false,429),'rateLimit'],
    [response('private text',false,502),'network'],
    [response('data: hidden text\n\n'),'invalidReply'],
    [response(delta),'invalidReply'],
    [response(delta+frame({type:'response.incomplete'})),'invalidReply'],
    [response(frame({type:'error',error:{code:'rate_limit_exceeded',message:'private'}})),'rateLimit'],
    [response(frame({type:'response.refusal.delta',delta:'private'})),'refused'],
    [response(JSON.stringify({stop_reason:'refusal',content:[{type:'text',text:'private'}]}),false),'refused'],
    [response(JSON.stringify({choices:[{message:{content:'1'},finish_reason:'length'}]}),false),'invalidReply'],
    [response(' '.repeat(4*1024*1024+1),false,200,65536),'invalidReply'],
  ]
  for (const [data,message] of errors) await assert.rejects(readSample(data,signal,noop),{message})
})

test('cancelling a pending read immediately closes its stream',async()=>{
  const idle=Object.assign(new Readable({read:noop}),{statusCode:200,headers:{'content-type':'text/event-stream'}})
  const controller=new AbortController()
  const reading=readSample(idle as unknown as IncomingMessage,controller.signal,noop)
  controller.abort(new Error('private detail'))
  await assert.rejects(reading,{message:'cancelled'})
  assert.equal(idle.destroyed,true)
})
