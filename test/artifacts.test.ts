import assert from 'node:assert/strict'
import { link, mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { PluginHandlerContext, PluginServerContext } from '@getpaseo/plugin/server'
import { activity, listFiles, previewFile, reference, resolveExcerpt, searchFiles, selectedLocator, withExcerpt } from '../shared/artifacts.ts'
import { checkedOwner, preview, verifyFile } from '../server/artifacts/files.ts'
import { registerArtifacts } from '../server/artifacts/index.ts'
import { recordedActivity } from '../server/artifacts/recorded.ts'

async function fixture() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'codex-console-files-')))
  const root = join(dir, 'workspace')
  const cwd = join(root, 'src')
  await mkdir(cwd, { recursive: true })
  const owner = await checkedOwner('a', 'w', root, cwd)
  assert.ok(owner)
  return { dir, root, cwd, owner }
}

test('artifact paths are scoped to the assigned workspace and reject sensitive locations, links and traversal', async () => {
  const { dir, root, cwd, owner } = await fixture()
  await writeFile(join(dir, 'outside.md'), 'not in workspace')
  await writeFile(join(cwd, 'secrets.json'), '{}')
  await writeFile(join(cwd, '.env'), 'hidden')
  await writeFile(join(cwd, 'auth.json'), '{}')
  await writeFile(join(cwd, 'document.md'), 'a report')
  await link(join(dir, 'outside.md'), join(cwd, 'hardlink.md'))
  await symlink(join(dir, 'outside.md'), join(cwd, 'linked.md'))
  await symlink(dir, join(cwd, 'subdir'))
  assert.equal(await checkedOwner('a', 'w', root, dir), undefined)
  for (const path of ['.env', 'secrets.json', 'auth.json', 'linked.md', 'hardlink.md', 'subdir/outside.md',
    '../../outside.md', join(dir, 'outside.md'), '../src/document.md']) {
    assert.equal(await verifyFile(owner, path, 1), undefined)
  }
  const entry = await verifyFile(owner, 'document.md', 5)
  assert.ok(entry)
  assert.equal(entry.item.path, 'src/document.md')
  assert.deepEqual(await preview(entry), { kind: 'text', text: 'a report' })
  const attachment = reference(entry.item)
  assert.equal(attachment.subtitle, 'src/document.md')
  assert.ok(!JSON.stringify(attachment).includes(dir))
  assert.ok(!JSON.stringify(attachment).includes('a report'))
  await writeFile(entry.absolute, 'changed after listing')
  assert.equal(await preview(entry), undefined)
})

test('preview rejects disguised image data, secrets in text and oversized files', async () => {
  const { cwd, owner } = await fixture()
  for (const [name, text] of [['fake.png', '<svg>'], ['sample.ts', 'password = "example"'], ['huge.txt', 'a'.repeat(131073)]]) {
    await writeFile(join(cwd, name), text)
    const entry = await verifyFile(owner, name, 1)
    assert.ok(entry)
    assert.equal(await preview(entry), undefined)
  }
  const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
  await writeFile(join(cwd, 'example.png'), Buffer.from(image, 'base64'))
  const png = await verifyFile(owner, 'example.png', 1)
  assert.ok(png)
  assert.deepEqual(await preview(png), { kind: 'image', uri: 'data:image/png;base64,' + image })
})

test('RPCs use completed Codex writes, expose only sanitized logs, and recheck workspace ownership for previews', async () => {
  const { root, cwd } = await fixture()
  const files = ['example.ts', 'skipped.ts', 'not-written.txt']
  for (const file of files) await writeFile(join(cwd, file), 'hello')
  const target = { agentId: 'a', workspaceId: 'w' }
  const agent = { id: 'a', workspaceId: 'w', cwd, provider: 'codex' }
  const tool = (id: string, path: string, status: string, type: string) => ({
    type: 'tool_call', name: 'edit_file', callId: id, status,
    detail: { type, filePath: path, content: 'not-public' },
  })
  const entries = [
    { type: 'reasoning', text: 'not-public' },
    { type: 'user_message', text: 'not-public' },
    tool('x', files[0], 'running', 'edit'), tool('x', files[0], 'completed', 'edit'),
    tool('y', files[1], 'failed', 'write'), tool('z', files[2], 'completed', 'read'),
    { type: 'assistant_message', text: 'report' },
  ].map(item => ({ provider: 'codex', timestamp: new Date().toISOString(), item }))
  const api = {
    agents: {
      ref: () => ({
        refresh: async () => ({ agent }),
        timeline: { refetch: async () => ({ agent, entries, agentId: agent.id, hasOlder: false, gap: false }) },
      }),
      list: async () => ({ entries: [{ agent }], pageInfo: { hasMore: false } }),
    },
    workspaces: { ref: () => ({ refresh: async () => ({ id: 'w', workspaceDirectory: root }) }) },
  }
  const context = { paseo: api } as unknown as PluginHandlerContext
  type Handler = (input: unknown, context: PluginHandlerContext) => Promise<unknown>
  const handlers = new Map<string, Handler>()
  const cleanup = registerArtifacts({ handle: (rpc: { name: string }, handler: Handler) => handlers.set(rpc.name, handler) } as unknown as PluginServerContext)
  const run = (name: string, args: object) => handlers.get(name)!(args, context)
  const feed = activity.output.parse(await run(activity.name, target))
  assert.equal(feed.entries.length, 3)
  assert.equal(feed.report, 'report')
  assert.ok(!JSON.stringify(feed).includes('not-public'))
  const list = listFiles.output.parse(await run(listFiles.name, { ...target, scope: 'session' }))
  assert.deepEqual(list.files.map(file => file.path), ['src/example.ts'])
  const found = searchFiles.output.parse(await run(searchFiles.name, { query: 'example' }))
  assert.equal(found.items[0].id, list.files[0].key)
  const query = { ...target, key: list.files[0].key }
  assert.deepEqual(await run(previewFile.name, query), { kind: 'text', text: 'hello' })
  assert.deepEqual(await run(previewFile.name, { ...target, key: 'another' }), { kind: 'unavailable' })
  agent.workspaceId = 'other'
  assert.deepEqual(await run(previewFile.name, query), { kind: 'unavailable' })
  await assert.rejects(run(listFiles.name, { ...target, scope: 'workspace' }))
  cleanup()
})

test('native child reports require a matching parent and workspace and omit tool outputs', async () => {
  const { dir, cwd, owner } = await fixture()
  const home = join(dir, 'codex')
  const sessions = join(home, 'sessions')
  await mkdir(sessions, { recursive: true })
  const row = (type: string, payload: object) => JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + '\n'
  const report = row('event_msg', { type: 'task_complete', last_agent_message: 'verified report' })
  for (const [id, path] of [['child', cwd], ['other', dir]]) {
    await writeFile(join(sessions, 'rollout-2026-12-22T11-00-00-' + id + '.jsonl'), [
      row('session_meta', { id, cwd: path, parent_thread_id: 'parent' }),
      row('event_msg', { type: 'exec_command_end', exit_code: 0, stdout: 'not-public', command: 'not-public' }),
      row('event_msg', { type: 'user_message', text: 'not-public' }), report,
    ].join(''))
  }
  const result = await recordedActivity(owner, 'parent', 'child', home)
  assert.equal(result.report, 'verified report')
  assert.equal(result.entries[0].tool, 'exec_command')
  assert.ok(!JSON.stringify(result).includes('not-public'))
  await assert.rejects(recordedActivity(owner, 'another', 'child', home))
  await assert.rejects(recordedActivity(owner, 'parent', 'other', home))
})

test('search only exposes metadata; explicit text and report attachments require the same workspace and fresh content', async () => {
  const {root,cwd} = await fixture()
  const file = join(cwd,'report #1.md')
  await writeFile(file,'content-from-file')
  let report = 'content-from-child'
  const source = {id:'worker',workspaceId:'workspace',cwd,provider:'codex',labels:{'paseo.parent-agent-id':'parent'}}
  const agents = {worker:source,parent:{...source,id:'parent',labels:{}},other:{...source,id:'other',workspaceId:'foreign'}}
  const api = {
    agents:{
      list:async()=>({entries:[{agent:source}],pageInfo:{hasMore:false}}),
      ref:(id:keyof typeof agents)=>({
        refresh:async()=>({agent:agents[id]}),
        timeline:{refetch:async()=>({agentId:id,entries:[
          {type:'tool_call',callId:'write',status:'completed',name:'edit',detail:{type:'edit',filePath:file}},
          {type:'assistant_message',text:report},
        ].map(item=>({item,provider:'codex',timestamp:new Date().toISOString()}))})},
      }),
    },
    workspaces:{ref:()=>({refresh:async()=>({id:'workspace',workspaceDirectory:root})})},
  }
  type Handler = (input:unknown,context:unknown)=>Promise<unknown>
  const handlers = new Map<string,Handler>()
  const dispose = registerArtifacts({handle:(contract:{name:string},fn:Handler)=>handlers.set(contract.name,fn)} as unknown as PluginServerContext)
  const result = searchFiles.output.parse(await handlers.get(searchFiles.name)!({query:''},{paseo:api}))
  assert.equal(result.items.length,2)
  assert.doesNotMatch(JSON.stringify(result),/content-from|\/private\//)
  for(const item of result.items) {
    const locator=selectedLocator(item)
    assert.ok(locator)
    const get = async (destination:string) => resolveExcerpt.output.parse(
      await handlers.get(resolveExcerpt.name)!({...locator,destination},{paseo:api}))
    assert.deepEqual(await get('other'),{})
    const text=locator.kind==='report'?report:'content-from-file'
    assert.equal((await get('parent')).text,text)
    const body=withExcerpt(item,text.repeat(2000))
    assert.ok(body.text.includes(text))
    assert.ok(body.text.length<=16000)
    assert.equal(selectedLocator(body),undefined)
    if(locator.kind==='report') report='unrelated-new-response'
    else {
      assert.match(item.url,/src\/report%20%231.md$/)
      await writeFile(file,'new result')
    }
    assert.deepEqual(await get('parent'),{})
  }
  dispose()
})
