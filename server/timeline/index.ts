import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { routeKind, routeSchema } from "../../shared/timeline.ts";
import type { Dashboard } from "../../shared/types.ts";

export async function appendRoute(paseo: PluginHandlerContext["paseo"], event: Dashboard["events"][number]) {
  const parsed = routeSchema.safeParse(event);
  if (!parsed.success || !Number.isSafeInteger(event.time)) return;
  const { from, to, reason } = parsed.data;
  if ((!from && !to) || (from === to && reason !== "retry") || (!from && (reason === "fixed" || reason === "auto"))) return;
  try {
    await paseo.agents.ref(event.agent).timeline.append({
      type: "plugin",
      id: ["codex-route", event.time, reason, from?.slice(-8), to?.slice(-8)].join("-"),
      kind: routeKind, version: 1,
      data: { reason, ...(from && { from }), ...(to && { to }) },
    });
  } catch {
    // 聊天记录暂时不可写时，不能让已经完成的请求再次发送。
  }
}
