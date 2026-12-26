import { defineTranslations } from "@getpaseo/plugin/client";
import en from "./locales/accounts/en.json";
import zhCN from "./locales/accounts/zh-CN.json";

export const accountMessages = defineTranslations({ resources: { en, "zh-CN": zhCN } });
