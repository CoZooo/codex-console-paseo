import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useContext } from "react";
import { PageVisible } from "./data.ts";
import { telemetryRpc, type TelemetryInput } from "../shared/telemetry.ts";

export function useTelemetry(host: string, input: TelemetryInput, enabled = true) {
  const read = useRpc(telemetryRpc);
  const visible=useContext(PageVisible)
  return useQuery({
    queryKey: ["codex-console", host, "telemetry", input],
    queryFn: () => read(input),
    enabled:enabled&&visible,
    staleTime: 10_000,
    refetchInterval: input.threadId ? 15_000 : 60_000,
    retry: 1,
  });
}
