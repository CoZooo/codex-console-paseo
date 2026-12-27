import type { QuotaWindow } from './types.ts'
import en from './locales/en.json' with {type:'json'}

export function planLabel(plan:string|undefined, translate:(key:'businessPremium'|`plans.${keyof typeof en.plans}`)=>string) {
  const key=plan?.trim().toLowerCase().replace(/[\s_()$-]+/g,'').replace(/^chatgpt/,'')
  if (key==='selfservebusinessprolite' || key==='selfservebusinesspremium') return translate('businessPremium')
  return key && Object.hasOwn(en.plans,key) ? translate(`plans.${key as keyof typeof en.plans}`) : plan
}

// 只排除已知不适用的共享额度，其他席位以当前账号实际返回的窗口为准。
const withoutFiveHours = new Set([
  'pro','prolite','promax','promore','pro100','pro200','pro500',
  'premium','businesspremium','selfservebusinessprolite','selfservebusinesspremium',
  'go','selfservebusinessusagebased','enterprisecbpusagebased',
])

export function acceptsWindow(plan:string|undefined,minutes:number) {
  if (minutes!==300 || !plan) return true
  const key=plan.toLowerCase().replace(/[\s_()$-]+/g,'').replace(/^chatgpt/,'')
  return !withoutFiveHours.has(key)
}

export function quotaWindows<T extends Pick<QuotaWindow,'minutes'>>(plan:string|undefined, windows:T[]) {
  return windows.filter(w=>acceptsWindow(plan,w.minutes))
}
