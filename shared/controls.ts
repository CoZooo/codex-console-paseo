import { defineRpc } from '@getpaseo/plugin'
import { z } from 'zod'

const id = z.string().min(1).max(256)
export const routeChoice = z.union([z.enum(['default','auto','gateway']),z.string().regex(/^[a-f0-9]{64}$/)])
export const appearance = z.object({
  theme:z.enum(['host','obsidian','slate','graphite','daylight']).default('host'),
  showSidebar:z.boolean().default(true),
  showRadar:z.boolean().default(false),
  showAccount:z.boolean().default(true),
  showAgents:z.boolean().default(true),
  showContext:z.boolean().default(true),
  showSpeed:z.boolean().default(true),
  showWhenNative:z.boolean().default(true),
  showPresetCapture:z.boolean().default(false),
})
export type Appearance = z.output<typeof appearance>
const phase = z.object({model:z.string().max(150).default(''),thinking:z.string().max(60).default('')})
export const workflow = z.object({
  retry:z.boolean().default(true),
  resume:z.boolean().default(false),
  notify:z.boolean().default(false),
  planner:phase.prefault({}),
  executor:phase.prefault({}),
})
export const settingsRpc = defineRpc({
  name:'controls.settings',
  input:z.object({appearance:appearance.optional(),workflow:workflow.optional()}),
  output:z.object({appearance,workflow}),
})
const session = z.object({
  id,title:z.string(),workspaceId:id.nullable(),workspace:z.string(),threadId:id.optional(),
  accountId:id.nullable(), selected:routeChoice, pending:routeChoice.optional(),
  running:z.boolean(),managed:z.boolean(),
})
export const rosterRpc = defineRpc({
  name:'controls.sessions',input:z.object({}),
  output:z.object({
    sessions:z.array(session),
    workspaces:z.array(z.object({id,title:z.string(),choice:routeChoice})),
  }),
})
export const workspaceRpc = defineRpc({
  name:'controls.workspace',input:z.object({workspaceId:id,choice:routeChoice.refine(v=>v!=='gateway')}),output:z.object({ok:z.boolean()}),
})
export const migrateRpc = defineRpc({
  name:'controls.migrate',
  input:z.object({agents:z.array(id).min(1).max(100),choice:z.union([routeChoice,z.literal('cancel')])}),
  output:z.object({applied:z.array(id),queued:z.array(id),skipped:z.array(id)}),
})
export const accountKey='codexConsoleAccountId'
export const composerAgentKey='codexConsoleAgentId'
export const pendingKey='codexConsolePendingAccountId'
export const workspaceKey='codexConsoleWorkspaceAccountId'
