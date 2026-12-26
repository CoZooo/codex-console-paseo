import { defineRpc } from '@getpaseo/plugin'
import { z } from 'zod'

export const packageLimit = 300_000
const owner = z.string().regex(/^[a-f0-9]{64}$/)
const count = z.number().int().nonnegative()
const status = z.enum(['ready','identity','cycle','plan','empty','invalid','limit','unavailable'])
export type DeviceStatus = z.infer<typeof status>
export const devicesRpc = defineRpc({
  name:'console.devices',
  input:z.discriminatedUnion('action',[
    z.object({action:z.literal('inspect'),id:owner}),
    z.object({action:z.literal('export'),id:owner,page:count}),
    z.object({action:z.literal('import'),id:owner,packet:z.string().min(1).max(packageLimit)}),
    z.object({action:z.literal('clear'),id:owner}),
  ]),
  output:z.object({
    status, imported:count, local:count, added:count.optional(), pages:count,
    packet:z.string().max(packageLimit).optional(), resetAt:count.optional(),
  }),
})
