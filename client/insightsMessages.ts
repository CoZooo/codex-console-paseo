import { defineTranslations } from "@getpaseo/plugin/client";
import en from "./locales/insights/en.json";
import zhCN from "./locales/insights/zh-CN.json";

export const insightsMessages = defineTranslations({ resources: { en, "zh-CN": zhCN } });
