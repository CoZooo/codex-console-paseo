import { defineTranslations, useRpc, useTranslation } from "@getpaseo/plugin/client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Text, View } from "react-native";
import type { Weekly } from "../shared/types.ts";
import { calibrationRpc } from "../shared/contracts.ts";
import { Button, Notice, ui, useTheme } from "./ui.tsx";
import { useFormat } from "./format.ts";
import { DeviceImport } from "./deviceImport.tsx";
import en from "./locales/capacity/en.json";
import zhCN from "./locales/capacity/zh-CN.json";

const messages = defineTranslations({ resources: { en, "zh-CN": zhCN } });

export function SampleControls({ host, id, week }: { host: string; id: string; week: Weekly }) {
  const { t } = useTranslation(messages);
  const { c, small } = useTheme();
  const { stamp } = useFormat();
  const cache = useQueryClient();
  const capture = useRpc(calibrationRpc);
  const change = useMutation({
    mutationFn: (action: "start" | "finish" | "clear") => capture({ id, action }),
    onSuccess: () => cache.invalidateQueries({ queryKey: ["codex-console", host] }),
  });
  const sample = week.calibration;
  return <View style={{ gap: 8 }}>
    {sample ? <Text style={{ ...ui.num, color: c.foreground, fontSize: small }}>
      {sample.end ? t("done", { start: stamp(sample.start), end: stamp(sample.end) }) : t("since", { time: stamp(sample.start) })}
    </Text> : null}
    <View style={ui.wrap}>
      {!sample?.end ? <Button compact label={t(sample ? "finish" : "start")} icon={sample ? "Square" : "Timer"}
        disabled={change.isPending} onPress={() => change.mutate(sample ? "finish" : "start")} /> : null}
      {sample ? <Button compact label={t("clear")} disabled={change.isPending} onPress={() => change.mutate("clear")} /> : null}
    </View>
    {change.isError ? <Notice warning>{t("failed")}</Notice> : null}
    <DeviceImport host={host} id={id} />
  </View>;
}
