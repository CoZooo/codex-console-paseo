import { message } from './messages.ts'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { accountVisibility, policy, price, calibration } from '../shared/contracts.ts'
import { appearance,workflow } from '../shared/controls.ts'
import { consolidatePrices } from '../shared/pricing.ts'

const accountId = z.string().regex(/^[a-f0-9]{64}$/)
const schema = z.object({
  resetAlerts:z.boolean().default(false),
  resetSince:z.number().default(0),
  resetSent:z.array(z.string()).default([]),
  appearance:appearance.prefault({}),
  workflow:workflow.prefault({}),
  enabled: z.boolean(), rotation: z.boolean().default(false),
  excluded: z.array(accountId).default([]),
  visibility:z.record(accountId,accountVisibility).default({}),
  defaultId: accountId.nullable(),
  displayId: accountId.nullable().default(null),
  order:z.array(accountId).default([]),
  notes:z.record(accountId,z.string().max(40)).default({}),
  prices:z.record(z.string(),price).default({}).transform(consolidatePrices),
  calibrations:z.record(accountId,calibration).default({}),
  refreshMode:policy.refreshMode.default('manual'),
  strategy:policy.strategy.default('balance'),
  threshold:policy.threshold.default(0),
  readings:z.record(accountId,z.object({
    updatedAt:z.number(),plan:z.string().optional(),
    windows:z.array(z.object({minutes:z.number(),used:z.number(),resetAt:z.number().nullable()})),
  })).default({}),
})
export type Settings = z.infer<typeof schema>
export const dataRoot = () => join(process.env.PASEO_HOME || join(homedir(),'.paseo'), 'plugin-data', 'codex-console')

export class Preferences {
  private value: Settings = schema.parse({enabled:false, defaultId:null})
  readonly root: string
  private pending: Promise<void>
  private listeners=new Set<(settings:Settings)=>void>()
  invalid = false

  constructor(root = dataRoot()) {
    this.root = root
    this.pending = readFile(join(root,'settings.json'),'utf8').then(text => {
      this.value = schema.parse(JSON.parse(text))
    }).catch(error => {
      if (error?.code !== 'ENOENT') this.invalid = true
    })
  }

  async read() {
    await this.pending
    return this.value
  }

  onChange(listener:(settings:Settings)=>void) {
    this.listeners.add(listener)
    return ()=>this.listeners.delete(listener)
  }

  update(patch: Partial<Settings> | ((previous:Settings) => Partial<Settings>)) {
    const operation = this.pending.then(async () => {
      if (this.invalid) throw new Error(message('repair'))
      const next = schema.parse({...this.value, ...(typeof patch === 'function' ? patch(this.value) : patch)})
      if (!next.enabled) next.rotation = false
      await mkdir(this.root,{recursive:true,mode:0o700})
      const path = join(this.root,'settings.json')
      const temp = path + '.' + process.pid + '.tmp'
      await writeFile(temp,JSON.stringify(next),{mode:0o600})
      await rename(temp,path)
      this.value = next
      for (const listener of this.listeners) listener(next)
    })
    this.pending = operation.catch(() => {})
    return operation
  }
}
