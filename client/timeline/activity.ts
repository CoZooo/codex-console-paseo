import { usePaseo, type PluginPaseoApi } from "@getpaseo/plugin/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { pendingQuestions, projectTasks } from "./model.ts";

export async function readQuestions(paseo: PluginPaseoApi, agentId: string) {
  const result = await paseo.agents.ref(agentId).refresh();
  return result?.agent.provider === "codex" ? pendingQuestions(result.agent.pendingPermissions) : [];
}

export const key = (host: string, id: string) => ["codex-console", host, "pending", id];

export function usePending(host: string, id: string) {
  const paseo = usePaseo();
  const cache = useQueryClient();
  useEffect(() => {
    const ref = paseo.agents.ref(id);
    return ref.subscribe(update => {
      const items = update.kind === "upsert" && update.agent.provider === "codex"
        ? pendingQuestions(update.agent.pendingPermissions) : [];
      cache.setQueryData(key(host, id), items);
    });
  }, [cache, host, id, paseo]);
  return useQuery({
    queryKey: key(host, id),
    queryFn: () => readQuestions(paseo, id),
    staleTime: 1500, gcTime: 0, refetchInterval: 30_000, retry: 1,
  });
}

export function useActivity(host: string, agentId: string) {
  const cache = useQueryClient();
  const paseo = usePaseo();
  const [limit, setLimit] = useState(100);
  const [connection, setConnection] = useState(0);
  const [offline, setOffline] = useState(false);
  const query = useQuery({
    queryKey: ["codex-console", host, "activity", agentId, limit],
    queryFn: async () => {
      const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit, projection: "projected" });
      if (page.error || page.agentId !== agentId) throw new Error("timeline");
      return { ...projectTasks(page.entries), older: page.hasOlder && limit < 800 };
    },
    gcTime: 0, staleTime: 1500, retry: 1,
  });
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      if (timer || !alive) return;
      timer = setTimeout(() => {
        timer = undefined;
        void cache.invalidateQueries({ queryKey: ["codex-console", host, "activity", agentId] });
      }, 300);
    };
    const subscription = paseo.agents.ref(agentId).timeline.subscribe(({ event }) => {
      if (!alive) return;
      if (event.type === "error") setOffline(true);
      if (event.type === "subscription_restored") setOffline(false);
      if (event.type === "permission_requested" || event.type === "permission_resolved" ||
          event.type === "replacement" || event.type === "rewind" || event.type === "subscription_restored") {
        void cache.invalidateQueries({ queryKey: key(host, agentId) });
      }
      if (event.type === "timeline" && !["tool_call", "todo"].includes(event.item.type)) return;
      update();
    });
    void subscription.ready.then(() => {
      if (alive) {
        setOffline(false);
        update();
      }
    }, () => { if (alive) setOffline(true); });
    return () => {
      alive = false;
      clearTimeout(timer);
      subscription();
    };
  }, [paseo, host, agentId, connection, cache]);
  return {
    ...query,
    offline,
    refresh: () => {
      if (offline) setConnection(n => n + 1);
      void query.refetch();
    },
    older: () => setLimit(n => Math.min(800, n * 2)),
  };
}
