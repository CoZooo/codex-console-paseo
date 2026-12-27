import { defineTranslations } from '@getpaseo/plugin/client'
import en from '../locales/bottom/en.json'
import zhCN from '../locales/bottom/zh-CN.json'

export const messages = defineTranslations({ resources: { en, 'zh-CN': zhCN } })
