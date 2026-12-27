import en from '../shared/locales/en.json' with {type:'json'}
import zhCN from '../shared/locales/zh-CN.json' with {type:'json'}
import { planLabel } from '../shared/quota.ts'

const language = Intl.DateTimeFormat().resolvedOptions().locale
const locale = language.startsWith('zh') ? zhCN : en
const resources = locale.notice

export function planName(plan?:string) {
  return planLabel(plan,key=>key==='businessPremium'?locale[key]:locale.plans[key.slice(6) as keyof typeof locale.plans])
}

export function message(key:keyof typeof resources, code = '') {
  return resources[key].replace('{{code}}',code)
}
