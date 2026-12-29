import type { Source } from './types.ts'

export const sourceNames:Record<Source,string> = {codex:'Codex','codex-plus':'Codex++',magpie:'Magpie'}

export function matchesSource(account: { sources: Source[] }, source: Source | 'all'): boolean {
  return source === 'all' || account.sources.includes(source)
}
