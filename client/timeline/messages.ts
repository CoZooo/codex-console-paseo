import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";
import en from "../locales/timeline/en.json";
import zhCN from "../locales/timeline/zh-CN.json";

export const timelineMessages = defineTranslations({ resources: { en, "zh-CN": zhCN } });

export function useMessages() {
  return useTranslation(timelineMessages);
}
