import type { PluginHandlerContext, PluginServerContext } from '@getpaseo/plugin/server'
import { activity, listFiles, previewFile, reference, resolveExcerpt, searchFiles, type Locator } from '../../shared/artifacts.ts'
import { createHash } from 'node:crypto'
import { checkedOwner, cleanText, preview, verifyFile, type FileInfo } from './files.ts'
import { recordedActivity } from './recorded.ts'

type Api = PluginHandlerContext['paseo']
type Timeline = Awaited<ReturnType<ReturnType<Api['agents']['ref']>['timeline']['refetch']>>
type Target = { agentId: string; workspaceId: string }
type RecordItem = { at: number; tool: string; status: 'completed' | 'running' | 'failed' | 'canceled' }

export function extract(entries: Timeline['entries']) {
  const paths = new Map<string, number>()
  const events = new Map<string, RecordItem>()
  let report: string | undefined
  let partial = false
  for (const { timestamp, item, provider } of entries) {
    const at = Date.parse(timestamp)
    if (provider !== 'codex' || !Number.isFinite(at)) continue
    if (item.type === 'user_message') report = undefined
    if (item.type === 'assistant_message') {
      report = cleanText(item.text) ? item.text.trim().slice(0, 16_000) || undefined : undefined
      if (item.text.length > 16_000) partial = true
    }
    if (item.type !== 'tool_call') continue
    if (/^[\w.-]{1,80}$/.test(item.name) && cleanText(item.name)) {
      events.set(item.callId, { at, tool: item.name, status: item.status })
    }
    if (item.status !== 'completed') continue
    const detail = item.detail
    if (detail.type === 'write' || detail.type === 'edit') paths.set(detail.filePath, at)
  }
  const log = [...events.values()].sort((a,b) => b.at - a.at)
  return { paths, entries: log.slice(0, 60), report, partial: partial || log.length > 60 }
}

async function inspect(api: Api, target: Target) {
  const { agentId, workspaceId } = target
  const handle = api.agents.ref(agentId)
  const { agent } = await handle.refresh() ?? {}
  if (!agent || agent.id !== agentId || agent.workspaceId !== workspaceId || agent.provider !== 'codex' ||
      agent.internal || agent.archivedAt) throw new Error('account-context')
  const workspace = await api.workspaces.ref(workspaceId).refresh()
  if (!workspace || workspace.id !== workspaceId) throw new Error('workspace-context')
  const owner = await checkedOwner(agentId, workspaceId, workspace.workspaceDirectory, agent.cwd)
  if (!owner) throw new Error('workspace-boundary')
  const page = await handle.timeline.refetch({ direction: 'tail', projection: 'projected', limit: 200 })
  if (page.agentId !== agentId || page.error || page.agent && (page.agent.provider !== 'codex' ||
    page.agent.id !== agentId || page.agent.cwd !== agent.cwd || page.agent.workspaceId !== workspaceId)) {
    throw new Error('timeline-context')
  }
  const result = extract(page.entries)
  return { ...result, owner, thread: agent.runtimeInfo?.sessionId, parent: agent.labels?.['paseo.parent-agent-id']?.trim(),
    partial: result.partial || page.hasOlder || page.gap }
}

function reportReference(target: Target, report: string): Locator {
  const key = createHash('sha256').update(JSON.stringify([target.workspaceId, target.agentId, report])).digest('hex')
  const path = 'subagents/' + target.agentId.replace(/[^\w.-]/g, '_') + '.md'
  return { agentId: target.agentId, workspaceId: target.workspaceId, path, key, kind: 'report' }
}

async function recent(api: Api, target: Target) {
  const { paths, owner, partial, parent, report } = await inspect(api, target)
  const list = [...paths].sort((a,b) => b[1] - a[1]).slice(0, 100)
  const files: FileInfo[] = []
  for (const [path, at] of list) {
    const file = await verifyFile(owner, path, at).catch(() => undefined)
    if (file) files.push(file)
  }
  return { files, partial: partial || paths.size > list.length,
    report: parent && report ? reportReference(target, report) : undefined }
}

async function collection(api: Api, target?: Target, expanded = false) {
  const sessions: Target[] = []
  const anchor = target ? await recent(api, target) : undefined
  let partial = anchor?.partial ?? false
  if (expanded || !target) {
    const page = await api.agents.list({
      page: { limit: 60 }, order: 'updated_at',
      filter: { workspaceId: target?.workspaceId, includeArchived: false, excludeSubagents: false },
    })
    for (const { agent } of page.entries) {
      if (agent.provider !== 'codex' || agent.archivedAt || agent.internal || agent.background || !agent.workspaceId ||
        target && (agent.workspaceId !== target.workspaceId || target.agentId === agent.id)) continue
      sessions.push({ agentId: agent.id, workspaceId: agent.workspaceId })
    }
    partial ||= page.pageInfo.hasMore || sessions.length > 12
  }
  const indexed = new Map<string, FileInfo>()
  const reports: Locator[] = []
  for (const file of anchor?.files ?? []) indexed.set(file.item.workspaceId + ':' + file.item.path, file)
  for (let start = 0; start < Math.min(sessions.length, 12); start += 3) {
    const batch = await Promise.allSettled(sessions.slice(start, start + 3).map(session => recent(api, session)))
    for (const result of batch) {
      if (result.status === 'rejected') {
        partial = true
        continue
      }
      partial ||= result.value.partial
      if (result.value.report) reports.push(result.value.report)
      for (const file of result.value.files) {
        const key = file.item.workspaceId + ':' + file.item.path
        if ((indexed.get(key)?.item.at ?? -Infinity) < file.item.at) indexed.set(key, file)
      }
    }
  }
  const files = [...indexed.values()].sort((a,b) => b.item.at - a.item.at)
  return { files: files.slice(0, 200).map(file => file.item), reports, partial: partial || files.length > 200 }
}

export function registerArtifacts(server: PluginServerContext): () => void {
  let cache: { at: number; result: ReturnType<typeof collection> } | undefined
  server.handle(listFiles, (input, { paseo }) => collection(paseo, input, input.scope === 'workspace'))
  server.handle(previewFile, async (input, { paseo }) => {
    try {
      const { files } = await recent(paseo, input)
      const found = files.find(file => file.item.key === input.key)
      const result = found && await preview(found)
      if (result) return result
    } catch {
      return { kind: 'unavailable' as const }
    }
    return { kind: 'unavailable' as const }
  })
  server.handle(activity, async (input, { paseo }) => {
    const { report, entries, partial, owner, thread } = await inspect(paseo, input)
    if (input.childThread) {
      if (!thread) throw new Error('child-parent')
      return recordedActivity(owner, thread, input.childThread)
    }
    return { report, entries, partial }
  })
  server.handle(resolveExcerpt, async (input, { paseo }) => {
    try {
      const destination = await paseo.agents.ref(input.destination).refresh()
      const agent = destination?.agent
      if (!agent || agent.id !== input.destination || agent.provider !== 'codex' || agent.workspaceId !== input.workspaceId ||
          agent.internal || agent.archivedAt) return {}
      if (input.kind === 'report') {
        const { parent, report } = await inspect(paseo, input)
        if (!parent || !report) return {}
        const ref = reportReference(input, report)
        return ref.key === input.key && ref.path === input.path ? { text: report } : {}
      }
      const { files } = await recent(paseo, input)
      const found = files.find(f => f.item.key === input.key && f.item.path === input.path && f.item.kind === input.kind)
      if (!found) return {}
      const result = await preview(found)
      return result?.kind === 'text' ? { text: result.text } : {}
    } catch { return {} }
  })
  server.handle(searchFiles, async ({ query }, { paseo }) => {
    if (!cache || Date.now() - cache.at > 10_000) {
      cache = { at: Date.now(), result: collection(paseo) }
    }
    const { files, reports } = await cache.result
    const needle = query.trim().toLowerCase()
    const matches = (item: {path:string}) => item.path.toLowerCase().includes(needle)
    const selected = reports.filter(matches)
    return { items: [...files.filter(matches).slice(0, 30 - selected.length), ...selected].map(reference) }
  })
  return () => { cache = undefined }
}
