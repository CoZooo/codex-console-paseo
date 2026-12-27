import type { UsageRange } from '../shared/usageRange.ts'

export function localDate(at:number, offset = 0) {
  const d = new Date(at)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset).getTime()
}

export function clockText(at:number) {
  const d = new Date(at)
  return [d.getHours(),d.getMinutes()].map(n=>String(n).padStart(2,'0')).join(':')
}

function atTime(day:number, clock:string) {
  const digits = /^(\d{1,2}):?(\d\d)$/.exec(clock.trim())
  if (!digits) return
  const h = Number(digits[1]), m = Number(digits[2])
  const date = new Date(day)
  date.setHours(h,m,0,0)
  if (date.getHours() === h && date.getMinutes() === m) return date.getTime()
}

export function selectedRange(start:number, end:number, startClock:string, endClock:string): UsageRange | 'invalidTime' | 'reversed' {
  const from = atTime(start,startClock), last = atTime(end,endClock)
  if (from == null || last == null) return 'invalidTime'
  if (last < from) return 'reversed'
  // 界面选到分钟，查询使用右开区间，保留最后一分钟内的所有响应。
  return {from, to:last + 60_000, timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone}
}
