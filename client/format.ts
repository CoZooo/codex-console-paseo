import { useTranslation } from '@getpaseo/plugin/client'
import { messages } from './messages.ts'
import type { Account } from '../shared/types.ts'
import { planLabel } from '../shared/quota.ts'
import { sourceNames } from '../shared/identity.ts'
import { quotaMeters, remaining } from './pace.ts'
export { remaining } from './pace.ts'

export function providerName(id?: string) {
  switch (id) {
    case "CodexPlusPlus": return "Codex++";
    case "magpie": return "Magpie";
    case "codex_console": return "Codex Console";
    default: return id;
  }
}

export function accountName(account: Account, accounts: Account[]) {
  if (account.note) return account.note;
  const same = accounts.filter(a => a.label === account.label);
  if (same.length < 2) return account.label;
  const unique = account.workspace && same.every(a => a.id === account.id || a.workspace !== account.workspace);
  return account.label + " · " + (unique ? account.workspace : account.id.slice(-6));
}



export function useFormat() {
  const { t,locale } = useTranslation(messages)
  const sources = {all:t('all'),...sourceNames}
  const statuses = {ready:t('ready'),limited:t('limited'),expired:t('expired'),disabled:t('disabled'),unavailable:t('unavailable')}
  const modelName = (name:string) => name === 'unknown' ? t('unknown') : name
  const planName = (plan?:string) => planLabel(plan,key=>t(key))
  const stamp = (time:number) => new Date(time).toLocaleString(locale,{
    month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false,
  })
  function resetLabel(time:number|null,now:number) {
    if (!time) return ''
    if (time <= now) return t('resetDue')
    const minutes = Math.ceil((time-now)/60000)
    const hours = Math.floor(minutes/60)
    if (hours >= 24) return t('resetDays',{days:Math.floor(hours/24),hours:hours%24})
    return hours ? t('resetHours',{hours,minutes:minutes%60}) : t('resetMinutes',{minutes})
  }
  function duration(minutes:number,compact=false) {
    if (!compact && minutes===10080) return t('week')
    if (minutes%1440===0) return t(compact?'d':'days',{n:minutes/1440})
    if (minutes%60===0) return t(compact?'h':'hours',{n:minutes/60})
    return t(compact?'m':'minutes',{n:minutes})
  }
  const percent = (value:number) => value>0 && value<1 ? '<1%' : Math.floor(value)+'%'
  function quotaPercent(account: Account, now: number) {
    const values = quotaMeters(account, now).flatMap(m => m.value == null ? [] : [m.value])
    return values.length ? percent(Math.min(...values)) : undefined
  }
  const tokens = (n:number) => n.toLocaleString(locale,{notation:'compact',maximumFractionDigits:1})
  function shortQuota(account:Account|undefined,now:number) {
    if (!account) return ''
    return account.windows.slice(0,2).map(period=>{
      const value=remaining(period,now)
      return duration(period.minutes,true)+' '+(value===null?'—':percent(value))
    }).join(' · ')
  }
  return {duration,stamp,statuses,resetLabel,sources,percent,quotaPercent,tokens,shortQuota,modelName,planName}
}
