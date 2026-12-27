export function planKey(raw?: string) {
  const name = raw?.trim().toLowerCase()
  if (!name) return
  const compact = name.replace(/[\s_()$-]+/g,'').replace(/^chatgpt/,'')
  return /^(?:plus|pro(?:lite|more|max|100|200|500)?)$/.test(compact) ? compact : name
}
