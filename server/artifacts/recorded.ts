import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { object, str } from '../accounts/auth.ts'
import { windowFor } from '../stats/index.ts'
import { cleanText, type Owner } from './files.ts'

const maxTail = 4 * 1024 * 1024

export async function recordedActivity(owner: Owner, parent: string, child: string,
  codexHome = process.env.CODEX_HOME || join(homedir(), '.codex')) {
  const { entries, files } = await windowFor([codexHome], {})
  const record = entries.find(item => item.session.threadId === child && item.session.parentId === parent)
  const file = files.get(child)
  if (!record || !file || !file.path.endsWith('.jsonl')) throw new Error('child-session')
  const dir = relative(await realpath(codexHome), await realpath(file.path)).split(sep)
  if (!['sessions', 'archived_sessions'].includes(dir[0]) || dir.includes('..')) throw new Error('child-folder')
  const fh = await open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await fh.stat()
    if (stat.ino !== file.inode || !stat.isFile() || stat.nlink !== 1) throw new Error('child-stale')
    const header = Buffer.alloc(Math.min(stat.size, 2 * 1024 * 1024))
    const { bytesRead } = await fh.read(header, 0, header.length, 0)
    const end = header.subarray(0, bytesRead).indexOf(10)
    if (end < 0) throw new Error('child-header')
    const first = object(JSON.parse(header.toString('utf8', 0, end)))
    const meta = object(first.payload)
    const spawn = object(object(object(meta.source).subagent).thread_spawn)
    const parentId = str(meta.parent_thread_id) ?? str(spawn.parent_thread_id)
    const cwd = str(meta.cwd)
    if (first.type !== 'session_meta' || meta.id !== child || parentId !== parent ||
      spawn.parent_thread_id && spawn.parent_thread_id !== parent || !cwd || resolve(cwd) !== cwd ||
      ![owner.root, owner.cwd].includes(await realpath(cwd))) throw new Error('child-owner')
    const start = Math.max(end + 1, stat.size - maxTail)
    const bytes = Buffer.alloc(stat.size - start)
    const read = await fh.read(bytes, 0, bytes.length, start)
    let report: string | undefined
    let partial = start > end + 1
    const events: { tool: string; at: number; status: 'completed' | 'failed' }[] = []
    // 只读取工具结果的状态与本轮最终回复，不转发命令参数、工具输出或用户消息。
    let cursor = partial ? bytes.indexOf(10) + 1 : 0
    while (cursor < read.bytesRead) {
      const newline = bytes.indexOf(10, cursor)
      if (newline < 0) break
      const line = bytes.subarray(cursor, newline)
      cursor = newline + 1
      const tags = line.toString('utf8', 0, 512).matchAll(/"type"\s*:\s*"([^"]+)"/g)
      const type = tags.next().value?.[1]
      if (type === 'session_meta') throw new Error('child-context')
      if (type !== 'event_msg') continue
      const event = tags.next().value?.[1]
      if (!event || !['task_started', 'turn_started', 'turn_aborted', 'task_complete', 'turn_complete',
        'exec_command_end', 'patch_apply_end', 'mcp_tool_call_end'].includes(event)) continue
      const row = object(JSON.parse(line.toString('utf8')))
      const item = object(row.payload)
      const at = Date.parse(str(row.timestamp) ?? '')
      if (!Number.isFinite(at) || row.type !== 'event_msg' || item.type !== event || item.thread_id && item.thread_id !== child) continue
      if (event === 'task_complete' || event === 'turn_complete') {
        const text = str(item.last_agent_message)
        report = text && cleanText(text) ? text.slice(0, 16_000) : undefined
        if (text && text.length > 16_000) partial = true
      } else if (event.endsWith('_end')) {
        const tool = event === 'mcp_tool_call_end' ? str(object(item.invocation).tool) : event.slice(0, -4)
        if (!tool || !/^[\w.-]{1,80}$/.test(tool) || !cleanText(tool)) continue
        const ok = item.success ?? (event === 'exec_command_end' ? item.exit_code === 0 :
          event === 'mcp_tool_call_end' ? 'Ok' in object(item.result) : item.status === 'completed')
        events.push({ at, tool, status: ok === true ? 'completed' : 'failed' })
      } else report = undefined
    }
    return { report, entries: events.slice(-60).reverse(), partial: partial || events.length > 60 }
  } finally {
    await fh.close()
  }
}
