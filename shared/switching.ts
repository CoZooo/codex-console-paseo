import { defineRpc } from '@getpaseo/plugin'
import { z } from 'zod'

export const reopenSessionRpc = defineRpc({
  name:'controls.reopen',
  input:z.object({
    agentId:z.string().min(1).max(256),
    choice:z.union([z.literal('gateway'),z.string().regex(/^[a-f0-9]{64}$/)]),
  }),
  output:z.object({status:z.enum(['applied','busy','unavailable','failed'])}),
})
