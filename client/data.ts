import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { messages } from "./messages.ts";
import { displayRpc, editRpc, policyRpc } from "../shared/contracts.ts";
import { useIsMutating, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { dashboardRpc, enableRpc, excludeRpc, refreshRpc, rotationRpc, selectRpc, statsRpc } from "../shared/contracts.ts";
import type { Dashboard } from "../shared/types.ts";
import type { UsageRange } from "../shared/usageRange.ts";
import { quotaWindows } from "../shared/quota.ts";
import { createContext, useContext, useLayoutEffect, useRef } from "react";

export const PageVisible = createContext(true)

// 数据和查询条件一起保留，防止切换时把上一账号的用量标到新账号上。
export function useLastResult<T, P>(scope:string, data:T|undefined, params:P) {
  const last=useRef<{scope:string;data:T;params:P}|null>(null)
  useLayoutEffect(()=>{
    if(data!==undefined) last.current={scope,data,params}
    else if(last.current?.scope!==scope) last.current=null
  },[scope,data,params])
  const prior=last.current
  if(data===undefined && prior?.scope===scope) return {...prior,retained:true}
  return {scope,data,params,retained:false}
}

const dashboardKey = (host: string) => ["codex-console", host, "accounts"] as const;

export function hiddenAccountIds(data?:Dashboard) {
  return data?.hiddenIds ?? data?.hiddenAccounts?.map(a=>a.id) ?? []
}

function syncVisibility(cache: QueryClient, host: string, data: Dashboard, current?: readonly unknown[]) {
  const key = dashboardKey(host)
  const hidden = new Set(hiddenAccountIds(data))
  const changed = cache.getQueriesData<Dashboard>({queryKey:key}).some(([,old])=>{
    if(!old) return false
    const ids = hiddenAccountIds(old)
    return ids.length!==hidden.size || ids.some(id=>!hidden.has(id))
  })
  if (!changed) return false

  // 已访问的标签仍保留查询；仅标记过期会在下次打开时先显示隐藏前的数字。
  void cache.resetQueries({queryKey:["codex-console",host],predicate:({queryKey:k})=>
    ["stats","audit","telemetry","children","pricing"].includes(String(k[2])) || (k[2]==="fingerprint" && k[3]==="catalog")})
  const others = {queryKey:key,predicate:(query:{queryKey:readonly unknown[]})=>query.queryKey!==current}
  void cache.cancelQueries(others)
  cache.setQueriesData<Dashboard>(others,previous=>{
    if (!previous) return previous
    const prior = new Map(previous.accounts.map(a=>[a.id,a.weekly]))
    const hideSession = previous.sessionAccountId && hidden.has(previous.sessionAccountId)
    return {...previous,displayId:data.displayId,shownId:data.shownId,
      ...(hideSession ? {sessionAccountId:undefined,nativeUsed:undefined,nativeSize:undefined} : {}),
      accounts:data.accounts.map(a=>{
        const week=prior.get(a.id)
        return week?.trend && week.resetAt===a.weekly?.resetAt ? {...a,weekly:{...a.weekly,trend:week.trend}} : a
      }),hiddenAccounts:data.hiddenAccounts,hiddenIds:data.hiddenIds}
  })
  if (current) void cache.invalidateQueries({queryKey:key,predicate:q=>q.queryKey!==current &&
    (q.state.data===undefined || q.queryKey[3]!=null || q.queryKey[4]!=null)})
  return true
}

export function useDashboard(host: string, agentId?: string, interval: number | false = false, includeTrend = false, model?: string | null) {
  const read = useRpc(dashboardRpc);
  const cache = useQueryClient()
  const visible = useContext(PageVisible)
  const { t } = useTranslation(messages);
  function translate(value: string) {
    const [key, source] = value.split(":");
    if (!Object.hasOwn(messages.resources.en.notice, key)) return t("failure");
    return t(`notice.${key as keyof typeof messages.resources.en.notice}`, { source });
  }
  return useQuery({
    queryKey: model ? [...dashboardKey(host), agentId, "model", model] :
      includeTrend ? [...dashboardKey(host), agentId, "weekly"] : [...dashboardKey(host), agentId],
    queryFn: async ({queryKey,signal}) => {
      const data = await read({ agentId, includeTrend, model:model || undefined })
      if (!signal.aborted) syncVisibility(cache,host,data,queryKey)
      return data
    },
    select: (data):Dashboard => ({
      ...data,
      accounts:data.accounts.map(account => ({
        ...account,
        windows:quotaWindows(account.plan,account.windows),
        error:account.error && translate(account.error),
        weekly:account.weekly && {...account.weekly,reason:account.weekly.reason && translate(account.weekly.reason)},
      })),
      issues:data.issues.map(translate),
      events:data.events.map(row=>({...row,reason:translate(row.reason)})),
    }),
    staleTime: 10_000,
    refetchInterval: visible && interval ? ({state})=>{
      const remaining=(state.data?.resetHint?.target??0)-Date.now()
      return remaining>0 ? Math.min(interval,remaining) : interval
    } : false,
    enabled:visible,
    retry: 1,
  });
}

type Action =
  | { type:"display"; id:string|null }
  | { type:"edit"; id:string; note?:string; move?:"up"|"down"; clearCooldown?:boolean; visibility?:"show"|"hide"|"auto" }
  | { type:"policy"; refreshMode?:Dashboard["refreshMode"]; strategy?:Dashboard["strategy"]; threshold?:number }
  | { type: "refresh"; id?: string }
  | { type: "select"; id: string | null }
  | { type: "rotation"; rotation: boolean }
  | { type: "exclude"; id: string; excluded: boolean }
  | { type: "enable"; enabled: boolean };

export function useActions(host: string, agentId?: string) {
  const { t } = useTranslation(messages);
  const refresh = useRpc(refreshRpc);
  const select = useRpc(selectRpc);
  const display = useRpc(displayRpc);
  const edit = useRpc(editRpc);
  const policy = useRpc(policyRpc);
  const enable = useRpc(enableRpc);
  const rotation = useRpc(rotationRpc);
  const exclude = useRpc(excludeRpc);
  const cache = useQueryClient();
  const key = dashboardKey(host);
  const pending = useIsMutating({
    mutationKey: key, predicate: m => (m.state.variables as Action)?.type !== "refresh",
  }) > 0;
  const refreshing = useIsMutating({
    mutationKey: key, predicate: m => (m.state.variables as Action)?.type === "refresh",
  }) > 0;
  const mutation = useMutation({
    mutationKey: key,
    mutationFn: (action: Action): Promise<Dashboard> => {
      switch (action.type) {
        case "display": return display({id:action.id});
        case "edit": return edit(action);
        case "policy": return policy(action);
        case "refresh": return refresh({ id: action.id, agentId });
        case "select": return select({ id: action.id, agentId });
        case "rotation": return rotation({ rotation: action.rotation });
        case "exclude": return exclude({ id: action.id, excluded: action.excluded });
        case "enable": return enable({ enabled: action.enabled });
      }
    },
    onSuccess: async (data, action) => {
      const queryKey = [...key, agentId];
      const changed = syncVisibility(cache,host,data)
      if (!changed && action.type==="display") {
        await cache.cancelQueries({ queryKey:key, predicate:q=>q.state.data!==undefined })
        cache.setQueriesData<Dashboard>({queryKey:key},previous=>previous && {
          ...previous,displayId:data.displayId,shownId:data.shownId,
        })
        return
      }
      await cache.cancelQueries({ queryKey, exact: true });
      cache.setQueryData(queryKey, data);
      if (action.type === "select" && agentId) {
        void cache.invalidateQueries({queryKey:["codex-console",host,"roster"]});
        if (!changed) {
          void cache.invalidateQueries({queryKey:[...key,agentId,"model"]});
          return;
        }
      }
      void cache.invalidateQueries({ queryKey: key, predicate: (query) => query.queryKey[3] !== agentId || query.queryKey[4] != null });
    },
  });
  return {
    run: mutation.mutate,
    pending,
    refreshing,
    action: mutation.isPending ? mutation.variables : null,
    error: mutation.isError ? t("failure") : null,
  };
}

export function useStats(host: string, threadId?: string, enabled = true, filters?: {
  range?: UsageRange
  days?: number; model?: string; provider?: string; accountId?:string; weekly?:boolean
  scope?:'main'|'subagent'; sort?:'recent'|'tokens'|'cost'
}) {
  const read = useRpc(statsRpc);
  const visible=useContext(PageVisible)
  return useQuery({
    queryKey: ["codex-console", host, "stats", threadId, filters],
    queryFn: () => read({ ...filters, threadId }),
    enabled:enabled&&visible,
    staleTime: 15_000,
    refetchInterval: threadId ? 15_000 : 60_000,
    retry: 1,
  });
}
