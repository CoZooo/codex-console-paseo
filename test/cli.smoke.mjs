import { spawn } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
import { launch } from '../server/launch.ts'
import pkg from '../package.json' with {type:'json'}

const root = await mkdtemp(join(tmpdir(),'codex-console-e2e-'))
let sent = 0
const server = createServer(async (req,res) => {
  assert.equal(req.headers.authorization,'Bearer console-test')
  assert.equal(req.url,'/v1/responses')
  let data = ''
  for await (const chunk of req) data += chunk
  assert.equal(JSON.parse(data).stream,true)
  sent++
  res.writeHead(200,{'Content-Type':'text/event-stream'})
  for (const obj of [
    {type:'response.created', response:{id:'resp_test'}},
    {type:'response.output_item.done',item:{id:'msg_test',type:'message',role:'assistant',content:[{type:'output_text',text:'pong'}]}},
    {type:'response.completed',response:{id:'resp_test',status:'completed',output:[]}},
  ]) res.write('event: '+obj.type+'\ndata: '+JSON.stringify(obj)+'\n\n')
  res.end()
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const port=server.address().port
const {wrap,env}=launch({port,secret:'console-test'}, {host:'127.0.0.1',port})
const child=spawn(wrap[0],[...wrap.slice(1),'codex','app-server'],{
  env:{PATH:process.env.PATH, CODEX_HOME:root, ...env}, cwd:root, stdio:'pipe'
})
child.stderr.on('data', d=>console.error(d.toString().slice(0,300)))
const rpc=(id,method,params)=>child.stdin.write(JSON.stringify({id,method,params})+'\n')
rpc(1,'initialize',{clientInfo:{name:'console_test',version:pkg.version},capabilities:{experimentalApi:true}})
const timer=setTimeout(()=>child.kill(),20000)
let done=false
try {
  for await (const line of createInterface({input:child.stdout})) {
    const msg=JSON.parse(line)
    if (msg.error || msg.method==='error') throw Error(JSON.stringify(msg.error ?? msg.params).slice(0,450))
    if(msg.id===1) {
      rpc(undefined,'initialized',{})
      rpc(2,'thread/start',{cwd:root,model:'gpt-5.4',approvalPolicy:'never',sandbox:'read-only',ephemeral:true})
    }
    if(msg.id===2) {
      assert.equal(msg.result.modelProvider,'codex_console')
      rpc(3,'turn/start',{threadId:msg.result.thread.id,input:[{type:'text',text:'ping'}]})
    }
    if(msg.method==='turn/completed') {
      assert.equal(msg.params.turn.status,'completed')
      done=true
      break
    }
  }
  assert.ok(done)
  assert.equal(sent,1)
  console.log('Codex app-server: one proxied Responses stream, turn completed.')
} finally {
  clearTimeout(timer)
  child.stdin.end()
  child.kill()
  server.closeAllConnections()
  server.close()
}
