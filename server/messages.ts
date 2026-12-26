import en from '../shared/locales/en.json' with {type:'json'}
import zhCN from '../shared/locales/zh-CN.json' with {type:'json'}

const language = Intl.DateTimeFormat().resolvedOptions().locale
const resources = language.startsWith('zh') ? zhCN.notice : en.notice

export function message(key:keyof typeof resources, code = '') {
  return resources[key].replace('{{code}}',code)
}
