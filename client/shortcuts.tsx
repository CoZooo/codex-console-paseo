import {
  useAgent, useAgents, useComposer, useComposers, type PluginClientContext, type PluginComposerItemProps, type PluginComposerPillItemProps,
  type PluginComposerPillPopoverProps,
} from "@getpaseo/plugin/client";
import { ComposerPill, Icon, ScrollView, Select, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { Dashboard } from "../shared/types.ts";
import { composerAgentKey } from "../shared/controls.ts";
import { Panel } from "./bottom/parts.tsx";
import { quotaMeters } from "./pace.ts";
import { QuotaRow } from "./sidebar.tsx";
import { useAppearance } from "./appearance.tsx";
import { useActions, useDashboard, useStats } from "./data.ts";
import { accountName, useFormat } from "./format.ts";
import { useControls } from "./controlMessages.ts";
import { Button, ConsoleTheme, Notice, ui, useTheme } from "./ui.tsx";
export { Sidebar } from "./sidebar.tsx";

function useOptions(data: Dashboard | undefined, scope: "draft" | "agent") {
  const { t } = useControls();
  const { sources, shortQuota, planName } = useFormat();
  if (!data) return { choices: [], selected: undefined };
  const now = Date.now();
  const label = (id?: string | null) => {
    const account = data.accounts.find(a => a.id === id);
    return account && accountName(account, data.accounts);
  };
  const active = data.agentChoice;
  const automatic = data.enabled && data.rotation && data.recommendedId;
  const canUseDefault = scope==="draft" || (data.defaultId ? data.accounts.some(a => a.id === data.defaultId && a.status === "ready") : automatic);
  const choices = [
    {
      value: "gateway", label: t(scope === "draft" ? "choice.original" : "choice.restore"),
      description: t(scope === "draft" ? "choice.gateway" : "choice.stop"),
    },
    ...(canUseDefault ? [{
      value: "default", label: t("choice.default"), description: scope==="draft" ? t("choice.inherit") : label(data.defaultId) ?? t("choice.auto"),
    }] : []),
    ...(automatic ? [{ value: "auto", label: t("choice.autoOption"), description: label(data.recommendedId) ?? t("choice.strategy") }] : []),
    ...data.accounts.filter(a => a.status === "ready").map(a => ({
      value: a.id, label: accountName(a, data.accounts),
      description: [planName(a.plan) || (a.kind === "api-key" ? t("apiKey") : null), a.sources.map(source => sources[source]).join(" / "), shortQuota(a, now)].filter(Boolean).join(" · "),
    })),
  ];
  return { choices, selected: data.pendingChoice ?? (active === undefined ? "default" : active ?? (automatic ? "auto" : undefined)) };
}

function QuickSwitch({ agentId, host, close, openScreen, layout, showUsage }: PluginComposerPillPopoverProps & { showUsage: () => void }) {
  const { t } = useControls();
  const { c, base, small } = useTheme();
  const { data, isPending, isError, refetch } = useDashboard(host.id, agentId, 30_000);
  const { action, pending, refreshing, error, run } = useActions(host.id, agentId);
  const toast = useToast();
  const { choices, selected } = useOptions(data, "agent");
  const active = data?.accounts.find(a => a.id === data.activeId);
  const scoped = data?.enabled && data.managed;
  return (
    <View style={{ flexShrink: 1, minHeight: 0, width: layout.compact ? "100%" : 342 }}>
      <View style={{ ...ui.row, padding: 12, borderBottomWidth: 1, borderBottomColor: c.border }}>
        <Text style={{ ...ui.grow, fontWeight: "600", color: c.foreground, fontSize: base }}>
          {t("choice.title")}
        </Text>
        {data?.proxy && data.accounts.some(a => a.kind === "chatgpt") ?
          <Button label={t("choice.refresh")} icon="RefreshCw" compact disabled={pending} busy={refreshing} onPress={() => run({ type: "refresh" })} /> : null}
      </View>
      <ScrollView style={{ flexShrink: 1, maxHeight: layout.compact ? undefined : 310 }} contentContainerStyle={{ padding: 8, gap: 4 }}>
        {isPending ? <ActivityIndicator color={c.accent} /> : null}
        {isError && !data ? <Button label={t("retry")} onPress={() => void refetch()} /> : null}
        {error ? <Notice warning>{error}</Notice> : null}
        {data && !data.proxy ? <Notice warning>{t("choice.proxy")}</Notice> : null}
        {scoped ? <Notice>{active ? t("choice.current", { name: accountName(active, data.accounts) }) : t("choice.next")}</Notice> : null}
        {scoped && !choices.some(choice => choice.value === selected) ? <Notice warning>{t("choice.missing")}</Notice> : null}
        {data && !scoped ? <Notice>{t("choice.stopped")}</Notice> : null}
        {data && !data.accounts.some(a => a.status === "ready") ? <Notice warning>{t("choice.unavailable")}</Notice> : null}
        {scoped ? choices.map(choice => {
          const checked = choice.value === selected;
          const disabled = checked || pending;
          const busy = action?.type === "select" && (action.id ?? "auto") === choice.value;
          return (
            <Pressable
              key={choice.value} accessibilityRole="radio" accessibilityState={{ checked, disabled, busy }}
              disabled={disabled}
              onPress={() => run({ type: "select", id: choice.value === "auto" ? null : choice.value }, {
                onSuccess() {
                  toast.show(choice.value === "gateway" ? t("choice.restored") : t("choice.useNext", { name: choice.label }));
                },
              })}
              style={state => ({
                ...ui.row, padding: 9, borderRadius: 8,
                backgroundColor: checked || (!disabled && (state.pressed || (state as { hovered?: boolean }).hovered)) ? c.surface2 : undefined,
              })}
            >
              <Icon name={choice.value === "auto" ? "Shuffle" : choice.value === "gateway" ? "Undo2" : choice.value === "default" ? "Route" : "UserRound"}
                size={15} color={checked ? c.accent : c.foregroundMuted} />
              <View style={{ ...ui.grow, gap: 3 }}>
                <Text style={{ color: c.foreground, fontWeight: "500", fontSize: base }}>{choice.label}</Text>
                <Text style={{ ...ui.num, color: c.foregroundMuted, fontSize: small }}>{choice.description}</Text>
              </View>
              <View style={{ width: 16, alignItems: "center", justifyContent: "center" }}>
                {busy ? <ActivityIndicator size={15} color={c.accent} /> :
                  checked ? <Icon name={data.pendingChoice ? "Clock" : "Check"} size={15} color={c.accent} /> : null}
              </View>
            </Pressable>
          );
        }) : null}
      </ScrollView>
      <View style={{ ...ui.wrap, padding: 10, borderTopWidth: 1, borderTopColor: c.border, justifyContent: "space-between" }}>
        <Button icon="Settings2" label={t("choice.manage")} onPress={() => { close(); openScreen({ screenId: "console" }); }} />
        <Button icon="ChartColumn" label={t("session.usage")} onPress={showUsage} />
      </View>
    </View>
  );
}

function resolved(data: Dashboard) {
  if (!data.enabled) return;
  const id = data.agentChoice === undefined ? data.defaultId : data.agentChoice;
  return data.accounts.find(account => account.id === (id ?? (data.rotation ? data.recommendedId : undefined)));
}

function AccountPopover(props: PluginComposerPillPopoverProps) {
  return <ConsoleTheme.Provider value={props.theme}>
    <QuickSwitch {...props} showUsage={() => {
      props.close();
      props.openScreen({screenId:"console",params:{tab:"stats"}});
    }} />
  </ConsoleTheme.Provider>;
}

function Pill({ agentId, host, openPopover, openScreen }: PluginComposerPillItemProps) {
  const { t, locale } = useControls();
  const { shortQuota } = useFormat();
  const { data } = useDashboard(host.id, agentId, 30_000);
  const { showAgents, showAccount } = useAppearance(host.id);
  const live = useAgents({hosts:[host.id],where:a=>a.parentAgentId===agentId && a.provider==="codex"});
  const thread = data?.threadId;
  const stats = useStats(host.id,thread,!!thread && showAgents);
  const count = live.length || (thread && stats.data?.sessions.filter(s=>s.parentId===thread).length);
  if (!data) return null;
  const active = data.accounts.find(a => a.id === data.activeId) ?? resolved(data);
  const name = active ? accountName(active, data.accounts) : t("choice.none");
  const short = name.length > 24 ? name.slice(0, 12) + "…" + name.slice(-9) : name;
  return <>
    {data.enabled && data.managed && showAccount ? <ComposerPill icon={data.proxy ? "UserRound" : "ShieldAlert"}
      label={[short,shortQuota(active,Date.now())].filter(Boolean).join(" · ")}
      title={[name,t("choice.select")].join(" · ")} onPress={() => openPopover(AccountPopover)}/> : null}
    {showAgents && count ? <ComposerPill icon="Bot" label={t("session.children",{n:count.toLocaleString(locale)})}
      title={t("session.openChildren")} onPress={()=>openScreen({screenId:"console",params:{tab:"agents"}})}/> : null}
  </>;
}

export function AgentAccount(props: PluginComposerPillItemProps) {
  const provider = useAgent(props.agentId, a => a.provider);
  const [composer] = useComposers({agentId:props.agentId});
  const tag = composer?.agent.metadata[composerAgentKey];
  useEffect(() => {
    // 底栏只收到当前输入器，上方入口能拿到宿主的会话标识。仅给可见的 Codex 会话补这个标识。
    if (provider==="codex" && composer?.context==="agent" && composer.agent.provider==="codex" && tag!==props.agentId) {
      void composer.setMetadata({[composerAgentKey]:props.agentId}).catch(()=>{});
    }
  },[provider,props.agentId,tag,composer?.context,composer?.agent.provider]);
  return provider === "codex" ? <Pill {...props} /> : null;
}

type AccountProps = PluginComposerItemProps & { openScreen: PluginClientContext["openScreen"] }

function AccountMeter({host,layout,agentId,openScreen}:AccountProps & {agentId:string}) {
  const { t } = useControls();
  const { c } = useTheme();
  const { planName, percent } = useFormat();
  const [revision,setRevision] = useState(0);
  const { data,refetch } = useDashboard(host.id,agentId,30_000);
  const actions = useActions(host.id);
  if (!data || data.managed || !data.accounts.length) return null;
  const now=Date.now();
  const last=data.accounts.find(a=>a.id===data.lastAccountId);
  const shown=data.accounts.find(a=>a.id===data.displayId) ?? last ?? data.accounts.find(a=>a.id===data.shownId);
  const values=quotaMeters(shown,now,data.resetHint).flatMap(m=>m.value==null?[]:[m.value]);
  const label=[shown?.note || planName(shown?.plan) || t("codex"),values.length ? percent(Math.min(...values)) : null].filter(Boolean).join(" ");
  const open=(account?:string)=>{
    setRevision(v=>v+1);
    openScreen({screenId:"console",params:account?{tab:"stats",account}:{tab:"accounts"}});
  };
  return <Panel key={revision} icon="UserRound" label={label} title={t("choice.quota")} color={c.foregroundMuted}
    caption={shown && accountName(shown,data.accounts)} sheet={layout.compact || layout.platform!=="web"}
    trailing={<Button compact icon="Settings2" label={t("choice.manage")} onPress={()=>open()}/>}
    refresh={()=>void refetch({cancelRefetch:false})}>
    {data.accounts.map(account=><QuotaRow key={account.id} account={account} now={now} data={{...data,shownId:shown?.id}}
      actions={actions} openUsage={()=>open(account.id)}/>)}
    {actions.error ? <Notice warning>{actions.error}</Notice> : null}
    <View style={ui.wrap}>
      {data.displayId ? <Button compact icon="Undo2" label={t("sidebar.restoreAuto")} disabled={actions.pending}
        onPress={()=>actions.run({type:"display",id:null})}/> : null}
      {data.proxy ? <Button compact icon="RefreshCw" busy={actions.refreshing} disabled={actions.pending}
        label={t("choice.refresh")} onPress={()=>actions.run({type:"refresh"})}/> : null}
    </View>
  </Panel>;
}

export function DraftAccount(props: AccountProps) {
  const {host}=props;
  const { t } = useControls();
  const { showAccount } = useAppearance(host.id);
  const composer = useComposer();
  const { data } = useDashboard(host.id);
  const { choices } = useOptions(data, "draft");
  if (!showAccount || composer.agent.provider !== "codex") return null;
  const agentId=composer.agent.metadata[composerAgentKey];
  if (composer.context==="agent") return typeof agentId==="string" && agentId ?
    <ConsoleTheme.Provider value={props.theme}><AccountMeter key={agentId} {...props} agentId={agentId}/></ConsoleTheme.Provider>:null;
  if (!data?.enabled) return null;
  const value = composer.agent.metadata.codexConsoleAccountId;
  const id = typeof value === "string" ? value : "gateway";
  if (!choices.some(c => c.value === id)) choices.push({ value: id, label: t("choice.fallback"), description: t("choice.invalid") });
  return <Select title={t("choice.draft")} icon={id === "gateway" ? "Route" : "UserRound"} value={id} options={choices}
    onValueChange={({ value }) => composer.setMetadata({ codexConsoleAccountId: value === "gateway" ? null : value })} />;
}
