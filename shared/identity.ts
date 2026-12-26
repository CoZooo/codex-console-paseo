import type { Source } from './types.ts'

export function matchesSource(account: { sources: Source[] }, source: Source | 'all'): boolean {
  return source === 'all' || account.sources.includes(source)
}
