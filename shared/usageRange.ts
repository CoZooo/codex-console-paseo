import { z } from 'zod'

export const usageRange = z.object({
  from: z.number().int().nonnegative(),
  to: z.number().int().nonnegative(),
  timeZone: z.string().min(1).max(80).refine(timeZone => {
    try { new Intl.DateTimeFormat('en', {timeZone}); return true } catch { return false }
  }).optional(),
}).refine(({from,to}) => from < to && to - from <= 366 * 86_400_000 && to <= 8_640_000_000_000_000)

export type UsageRange = z.infer<typeof usageRange>
