import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AgentPermissionRequest, AgentTimelineItem, ToolCallTimelineItem } from '@getpaseo/protocol/agent-types'
import type { PluginHandlerContext } from '@getpaseo/plugin/server'
import { pendingQuestions, prepareAnswers, projectTasks, transformTool } from '../client/timeline/model.ts'
import { appendRoute } from '../server/timeline/index.ts'
import { answersSchema, questionKind, retryKind, routeKind } from '../shared/timeline.ts'

const prompt = { id:'color', header:'Palette', question:'Which colors?', multiSelect:true,
  options:[{label:'Red'}, {label:'Blue'}] }
const request: AgentPermissionRequest = {
  id:'permission-1', provider:'codex', kind:'question', name:'request_user_input',
  input:{questions:[prompt,{id:'notes',header:'Notes',question:'Any extras?'}]},
}
const response: ToolCallTimelineItem = {
  type:'tool_call',name:request.name,callId:'q',error:null,status:'completed',
  detail:{type:'plain_text', icon:'brain', text:'Original question'},
  metadata:{questions:[prompt],answers:{color:['Red','Blue']}},
}

test('question controls accept only non-secret Codex questions, never native plan or tool approvals', () => {
  const questions = pendingQuestions([
    {...request,kind:'plan'}, {...request,kind:'tool'}, {...request,provider:'other'},
    {...request,input:{questions:[{...prompt,isSecret:true}]}}, {...request,name:'approval'},
    {...request,input:{questions:[prompt,{...prompt,header:'Second'}]}},
    {...request,input:{questions:[prompt,{...prompt,id:'other'}]}},
    {...request,input:{questions:[{...prompt,header:'__proto__'}]}},
    {...request,mcp:{server:'demo',tool:'example'}}, request,
  ])
  assert.equal(questions.length,1)
  assert.equal(prepareAnswers(questions[0],{color:['Red']}),undefined)
  assert.equal(prepareAnswers(questions[0],{color:['Invalid'], notes:['Use defaults']}),undefined)
  assert.equal(prepareAnswers(questions[0],{color:['Red'],notes:[' ']}),undefined)
  assert.deepEqual(prepareAnswers(questions[0],{color:['Red','Blue'],notes:['  Other  ']}),{
    Palette:'Red, Blue',Notes:'Other',
  })
})

test('asynchronous replies use Codex question IDs and preserve freeform answers', () => {
  const [pending] = pendingQuestions([{...request,name:'request_user_input_async',
    input:{questions:[{...prompt,id:'0',header:'Question 1',isOther:true,multiSelect:false}]}}])
  assert.deepEqual(prepareAnswers(pending,{'0':['Green, gray']}),{'0':'Green, gray'})
  assert.equal(prepareAnswers(pending,{'0':['Blue','Red']}),undefined)
})

test('native running questions, errors, MCP, tools and secret responses keep host rendering', () => {
  for (const item of [
    {...response,status:'running'}, {...response,status:'failed',error:'failure'},
    {...response,metadata:{questions:[{...prompt,isSecret:true}],answers:{color:['not-public']}}},
    {...response,metadata:{questions:[prompt],answers:{}}}, {...response,mcp:{server:'x',tool:'y'}},
    {...response,name:'request_user_input_async',metadata:{}}, {...response,name:'exec_command'},
    {...response,detail:{type:'shell',command:'private'}},
  ] satisfies ToolCallTimelineItem[]) assert.equal(transformTool(item,'complete'),undefined)
  assert.equal(transformTool(response,'streaming'),undefined)
  const row = transformTool(response,'complete')?.items[0]
  assert.equal(row?.kind,questionKind)
  assert.equal(transformTool({...response,name:'request_user_input_async'},'complete')?.items[0].kind,questionKind)
  assert.deepEqual(answersSchema.parse(row?.data).entries[0].answers,['Red','Blue'])
  const retry = {...response,name:'codex_retry',metadata:{source:'codex_stream_retry',synthetic:true}}
  assert.equal(transformTool(retry,'complete'),undefined)
  assert.equal(transformTool({...retry,detail:{type:'plain_text'}},'complete')?.items[0].kind,retryKind)
})

test('Codex task snapshots replace old progress and deduplicate completed tool and child updates', () => {
  const item = (item:AgentTimelineItem, provider = 'codex') => ({provider,item,seqEnd:0})
  const detail = { type:'shell' as const, command:'not-public', output:'not-public' }
  const shell = {...response,name:'exec_command',callId:'s',detail}
  const sub = {...shell,callId:'agent',name:'spawn_agent',detail:{type:'sub_agent' as const,
    subAgentType:'worker',childSessionId:'child',log:'not-public',actions:[{index:0,toolName:'read'}]}}
  const activity = projectTasks([
    item({type:'todo',items:[{text:'Old',completed:false}]}),
    item({type:'todo',items:[{text:'Current',completed:false,status:'in_progress'}]}),
    item({type:'todo',items:[{text:'Other',completed:true}]},'other'),
    item({...shell,status:'running'}),item(shell),item({...sub,status:'running'}),item(sub),
    item({...response,status:'running'}),item(response),
    item({type:'user_message',text:'not-public'}),item({type:'reasoning',text:'not-public'}),
  ])
  assert.deepEqual(activity.steps,[{text:'Current',completed:false,status:'in_progress'}])
  assert.equal(activity.tools.length,1)
  assert.equal(activity.tools[0].status,'completed')
  assert.equal(activity.replies.length,1)
  assert.equal(activity.agents[0].steps,1)
  assert.equal(activity.agents[0].child,'child')
  assert.equal(JSON.stringify(activity).includes('not-public'),false)
  assert.deepEqual(projectTasks([item({type:'todo',items:[]})]).steps,[])
})

test('route notes use stable IDs, omit initial selection and never persist account names or raw errors', async () => {
  const stored = new Map<string,unknown>()
  const api = { agents:{ref:(agent:string) => ({timeline:{
    append: async (row:{id:string}) => {
      assert.equal(agent,'agent')
      stored.set(row.id,row)
    },
  }})} } as unknown as PluginHandlerContext['paseo']
  const from = '1'.repeat(64), to = '2'.repeat(64)
  const event = {agent:'agent',time:123,reason:'changed',from,to}
  await appendRoute(api,{...event,reason:'auto',from:undefined})
  await appendRoute(api,{...event,reason:'raw message'})
  await appendRoute(api,{...event,from:'name@example.invalid'})
  await appendRoute(api,{...event,to:from})
  assert.equal(stored.size,0)
  await appendRoute(api,event)
  await appendRoute(api,event)
  assert.equal(stored.size,1)
  assert.deepEqual([...stored.values()][0],{type:'plugin',id:[...stored.keys()][0],kind:routeKind,version:1,
    data:{from,to,reason:'changed'}})
  await appendRoute(api,{ ...event, reason:'retry',to:undefined })
  assert.equal(stored.size,2)
  assert.deepEqual([...stored.values()][1],{type:'plugin',id:[...stored.keys()][1],kind:routeKind,version:1,
    data:{from,reason:'retry'}})
  await assert.doesNotReject(appendRoute({} as PluginHandlerContext['paseo'],event))
})
