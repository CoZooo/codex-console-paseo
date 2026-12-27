import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { recordedChildren } from '../client/agentHistory.ts'
import { readStats } from '../server/stats/index.ts'
import { statsRpc } from '../shared/contracts.ts'

test('native child sessions are searchable and billable beyond the first page, without mixing parents', async () => {
  const root = await mkdtemp(join(tmpdir(), 'console-child-history-'))
  const dir = join(root, 'sessions')
  await mkdir(dir)
  const now = Date.now()
  async function write(id:string, n:number, parent?:string) {
    const row = (type:string, payload:object) => JSON.stringify({type, timestamp:new Date(now-n*1000).toISOString(), payload})
    const link = !parent ? {} : n%2 ? {parent_thread_id:parent} : {source:{subagent:{thread_spawn:{parent_thread_id:parent}}}}
    const usage = {input_tokens:130, cached_input_tokens:100, output_tokens:15}
    await writeFile(join(dir, 'rollout-2025-05-10T11-00-00-'+id+'.jsonl'), [
      row('session_meta', {id,...link}),
      row('token_usage_record', {thread_id:id, response_id:'response-'+id, model:n === 52 ? 'gateway/gpt-5.5' : 'gpt-5.4', usage}),
    ].join('\n')+'\n')
  }
  await write('parent', 1)
  await write('sibling', 1, 'other')
  await Promise.all(Array.from({length:53},(_,n)=>write('child-'+n,n,'parent')))
  const filters = statsRpc.input.parse({scope:'subagent',parentThread:'parent',days:30})
  const page = await readStats([root],undefined,filters)
  const next = await readStats([root],undefined,{...filters,sessionOffset:50})
  assert.equal(page.sessionCount,53)
  assert.equal(page.sessions.length,50)
  assert.deepEqual(next.sessions.map(s=>s.threadId),['child-50','child-51','child-52'])
  assert.equal(next.input,53*130)
  assert.equal(next.sessions[2].requests,1)
  assert.ok(next.sessions[2].cost)
  const search = await readStats([root],'parent',{...filters,sessionSearch:'CHILD-52'})
  assert.deepEqual(search.sessions,next.sessions.slice(-1))
  const model = await readStats([root],undefined,{...filters,sessionSearch:'GPT-5.5'})
  assert.deepEqual(model.sessions,search.sessions)
  const other = await readStats([root],undefined,{scope:'subagent',sessionSearch:'other'})
  assert.deepEqual(other.sessions.map(s=>s.threadId),['sibling'])
  const bill = await readStats([root],'child-52',{days:30})
  assert.deepEqual(bill.sessions[0],next.sessions[2])
})

test('deduplicates live and recorded children and links only unique parents in the current host', () => {
  const row = {input:15, output:3, cached:12, reasoning:1, files:[], updatedAt:1, model:'fixture'}
  const child = {...row,threadId:'child',parentId:'parent'}
  const second = {...child,threadId:'second'}
  const records = [child,second,second,{...row,threadId:'main'},{...child,threadId:'elsewhere',parentId:'other'}]
  const parent = {id:'paseo-parent',threadId:'parent',title:'Project',workspaceId:'first'}
  const mapped = {...parent,id:'paseo-live',threadId:'child'}
  const live = new Set(['paseo-live'])
  assert.deepEqual(recordedChildren(records,[parent,mapped],live,'parent'),[{session:second,parent}])
  const duplicate = {...parent,id:'another-parent',workspaceId:'second'}
  const result = recordedChildren(records,[parent,mapped,duplicate],live)
  assert.equal(result.length,2)
  assert.ok(result.every(row=>!row.parent))
  assert.equal(recordedChildren(records,[],new Set()).length,3)
})
