import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";
import en from "./locales/controls/en.json";
import zhCN from "./locales/controls/zh-CN.json";

export const controlMessages = defineTranslations({ resources: { en, "zh-CN": zhCN } });

export function useControls() {
  return useTranslation(controlMessages);
}
