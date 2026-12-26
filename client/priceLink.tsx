import { createContext, useContext } from 'react'
import { View,Text } from 'react-native'
import { useTranslation } from '@getpaseo/plugin/client'
import type { Weekly } from '../shared/types.ts'
import { Button, ui, useTheme } from './ui.tsx'
import { messages } from './messages.ts'
import { insightsMessages } from './insightsMessages.ts'

export const PricingContext = createContext<(model?:string)=>void>(()=>{})

export function PriceLink({model,compact=true}:{model?:string;compact?:boolean}) {
  const {t}=useTranslation(messages)
  const open=useContext(PricingContext)
  return <Button label={model || t('pricing')} icon="Tags" compact={compact} onPress={()=>open(model)}/>
}

export function PricingCoverage({week}:{week:Weekly}) {
  const {t}=useTranslation(insightsMessages)
  const {c,small}=useTheme()
  const missing=week.unpricedModels ?? []
  if (!missing.length) return null
  return <View style={ui.wrap}>
    <Text style={{fontSize:small,color:c.foregroundMuted}}>{t('pricing.set')}</Text>
    {missing.map(model=><PriceLink key={model} model={model}/>)}
  </View>
}
