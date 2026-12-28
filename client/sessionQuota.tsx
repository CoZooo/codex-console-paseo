import {View} from 'react-native'
import type {Dashboard} from '../shared/types.ts'
import {useControls} from './controlMessages.ts'
import {useActions} from './data.ts'
import {QuotaRow} from './sidebar.tsx'
import {Button,Notice,ui} from './ui.tsx'

export function currentAccount(data?:Dashboard) {
  return data?.accounts.find(a=>a.id===data.sessionAccountId)
}

export function SessionQuota({host,data,openUsage}:{host:string;data?:Dashboard;openUsage:()=>void}) {
  const {t}=useControls()
  const actions=useActions(host)
  const account=currentAccount(data)
  if (!data || !account) return null
  return <View style={{gap:6}}>
    <QuotaRow session account={account} now={Date.now()} data={data} actions={actions} openUsage={openUsage}/>
    {actions.error?<Notice warning>{actions.error}</Notice>:null}
    {data.proxy?<View style={ui.wrap}>
      <Button compact icon="RefreshCw" busy={actions.refreshing} disabled={actions.pending}
        label={t('choice.refresh')} onPress={()=>actions.run({type:'refresh',id:account.id})}/>
    </View>:null}
  </View>
}
