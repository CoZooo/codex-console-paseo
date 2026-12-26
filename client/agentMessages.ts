import { defineTranslations } from "@getpaseo/plugin/client";
import en from "./locales/agents/en.json";
import zhCN from "./locales/agents/zh-CN.json";

export const agentMessages = defineTranslations({ resources: { en, "zh-CN": zhCN } });
