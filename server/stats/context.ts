import type { Telemetry } from '../../shared/telemetry.ts'
import { object, rows, type Json } from '../accounts/auth.ts'

type Categories = NonNullable<Telemetry['categories']>
type Category = keyof Categories
const empty = (): Categories => ({
  messages: 0, tools: 0, paseo: 0, skills: 0, system: 0, rules: 0, mcp: 0, agents: 0, other: 0,
})

function category(role: unknown, text: string): Category {
  const head = text.slice(0, 240).trimStart()
  if (/^<(?:subagent_notification|subagents?|multi_agent_role)\b/i.test(head)) return 'agents'
  if (/^<(?:skill|skills_instructions)\b|^## Skills\b/i.test(head)) return 'skills'
  if (/^# AGENTS\.md\b|^<(?:instructions|user_instructions|project_doc)\b/i.test(head)) return 'rules'
  if (/^<paseo[_:>-]/i.test(head) || role === 'developer' && /\bPaseo\b/i.test(head)) return 'paseo'
  if (role === 'system' || role === 'developer' || /^<environment_context\b/i.test(head)) return 'system'
  return 'messages'
}

function tool(name: unknown): Category {
  if (typeof name !== 'string') return 'tools'
  if (/^mcp[._:/]/.test(name)) return 'mcp'
  if (/^(?:spawn_agent|wait_agent|send_message|close_agent|list_agents|resume_agent)$/.test(name)) return 'agents'
  return 'tools'
}

// Codex 只记录上下文总量。分类按文本体积估算，未记录的部分留给“其他”。
export class ContextProfile {
  private weights = empty()
  private base = 0
  private pending = new Map<string, Category>()

  start(meta: Json) {
    const text = object(meta.base_instructions).text
    this.base = typeof text === 'string' ? Buffer.byteLength(text) : 0
  }

  compact(payload: Json) {
    this.weights = empty()
    this.pending.clear()
    const replacement = rows(payload.replacement_history)
    if (replacement.length) {
      for (const item of replacement) this.record(item)
    } else if (typeof payload.message === 'string') {
      this.weights.messages = Buffer.byteLength(payload.message)
    }
  }

  record(item: Json) {
    if (item.type === 'message') {
      for (const part of rows(item.content)) {
        if (typeof part.text === 'string') this.weights[category(item.role, part.text)] += Buffer.byteLength(part.text)
      }
      return
    }
    const id = typeof item.call_id === 'string' && item.call_id.length <= 128 ? item.call_id : undefined
    if (item.type === 'function_call' || item.type === 'custom_tool_call') {
      const key = tool(item.name)
      const args = item.arguments ?? item.input
      if (typeof args === 'string') this.weights[key] += Buffer.byteLength(args)
      if (id && key !== 'tools') {
        if (this.pending.size >= 128) this.pending.clear()
        this.pending.set(id, key)
      }
    } else if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') {
      const key = id && this.pending.get(id) || 'tools'
      if (id) this.pending.delete(id)
      if (typeof item.output === 'string') this.weights[key] += Buffer.byteLength(item.output)
      else for (const part of rows(item.output)) {
        if (typeof part.text === 'string') this.weights[key] += Buffer.byteLength(part.text)
      }
    }
  }

  snapshot(total: number): Categories | undefined {
    const values = { ...this.weights }
    const bytes = Object.values(values).reduce((n, value) => n + value, 0)
    if (!bytes) return
    values.system += this.base
    const divisor = Math.max(4, (bytes + this.base) / total)
    let left = total
    for (const key of Object.keys(values) as Category[]) {
      values[key] = Math.min(left, Math.round(values[key] / divisor))
      left -= values[key]
    }
    values.other += left
    return values
  }
}
