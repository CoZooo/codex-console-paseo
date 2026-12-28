import {
  useAgent, useAgents, useComposer, useComposers, useTranslation, type PluginClientContext, type PluginComposerItemProps, type PluginComposerPillItemProps,
  type PluginComposerPillPopoverProps,
} from "@getpaseo/plugin/client";
import { ComposerPill, Icon, ScrollView, Select, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { Dashboard } from "../shared/types.ts";
import { composerAgentKey } from "../shared/controls.ts";
import { Panel } from "./bottom/parts.tsx";
import { currentAccount, SessionQuota } from "./sessionQuota.tsx";
import { useAppearance } from "./appearance.tsx";
import { useActions, useDashboard, useStats } from "./data.ts";
import { accountName, useFormat } from "./format.ts";
import { useControls } from "./controlMessages.ts";
import { accountMessages } from "./accountMessages.ts";
import { Button, ConsoleTheme, Notice, ui, useTheme } from "./ui.tsx";
export { Sidebar } from "./sidebar.tsx";

function useOptions(data: Dashboard | undefined, scope: "draft" | "agent") {
  const { t } = useControls();
  const { t: accountText } = useTranslation(accountMessages);
  const { sources, shortQuota, planName } = useFormat();
  if (!data) return { choices: [], selected: undefined };
  const now = Date.now();
  const label = (id?: string | null) => {
    if (id && data.hiddenIds?.includes(id)) return accountText("visibility.hidden");
    const account = data.accounts.find(a => a.id === id);
    return account && accountName(account, data.accounts);
  };
  const active = data.agentChoice;
  const automatic = data.enabled && data.rotation && data.recommendedId;
  const canUseDefault = scope==="draft" || (data.defaultId ? [...data.accounts,...(data.hiddenAccounts??[])].some(a => a.id === data.defaultId && a.status === "ready") : automatic);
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

function AccountPopover(props: PluginComposerPillPopoverProps) {
  const [choose, setChoose] = useState(false);
  const [composer] = useComposers({agentId:props.agentId});
  const {data} = useDashboard(props.host.id,props.agentId,30_000,false,composer?.agent.model);
  const {t} = useControls();
  const account = currentAccount(data);
  const showUsage = () => {
    props.close();
    props.openScreen({screenId:"console",params:{tab:"stats",...(account ? {account:account.id} : {})}});
  };
  return <ConsoleTheme.Provider value={props.theme}>
    {choose ? <QuickSwitch {...props} showUsage={showUsage}/> :
      <ScrollView style={{flexShrink:1,width:props.layout.compact?"100%":344}} contentContainerStyle={{padding:14,gap:10}}>
        <SessionQuota host={props.host.id} data={data} openUsage={showUsage}/>
        <Button compact label={t("session.account")} icon="ArrowLeftRight" onPress={()=>setChoose(true)}/>
      </ScrollView>}
  </ConsoleTheme.Provider>;
}

function Pill({ agentId, host, openPopover, openScreen, model }: PluginComposerPillItemProps & {model?:string|null}) {
  const { t, locale } = useControls();
  const { quotaPercent } = useFormat();
  const { data } = useDashboard(host.id, agentId, 30_000,false,model);
  const { showAgents, showAccount } = useAppearance(host.id);
  const live = useAgents({hosts:[host.id],where:a=>a.parentAgentId===agentId && a.provider==="codex"});
  const thread = data?.threadId;
  const stats = useStats(host.id,thread,!!thread && showAgents);
  const count = live.length || (thread && stats.data?.sessions.filter(s=>s.parentId===thread).length);
  if (!data) return null;
  const active = currentAccount(data);
  const name = active ? accountName(active, data.accounts) : t("choice.title");
  return <>
    {data.enabled && data.managed && showAccount ? <ComposerPill icon={data.proxy ? "UserRound" : "ShieldAlert"}
      label={active ? quotaPercent(active, Date.now()) ?? t("unknown") : name}
      title={[name,t("choice.quota")].join(" · ")} onPress={() => openPopover(AccountPopover)}/> : null}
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
  return provider === "codex" ? <Pill {...props} model={composer?.agent.model} /> : null;
}

type AccountProps = PluginComposerItemProps & { openScreen: PluginClientContext["openScreen"] }

function AccountMeter({host,layout,agentId,model,openScreen}:AccountProps & {agentId:string;model:string|null}) {
  const { t } = useControls();
  const { c } = useTheme();
  const { quotaPercent } = useFormat();
  const [revision,setRevision] = useState(0);
  const { data,refetch } = useDashboard(host.id,agentId,30_000,false,model);
  const shown=currentAccount(data);
  if (!data || data.managed || !shown) return null;
  const label = quotaPercent(shown, Date.now()) ?? t("unknown");
  return <Panel key={revision} icon="UserRound" label={label} title={t("choice.quota")} color={c.foregroundMuted}
    sheet={layout.compact || layout.platform!=="web"}
    openConsole={() => openScreen({screenId:"console",params:{tab:"accounts"}})}
    refresh={()=>void refetch({cancelRefetch:false})}>
    <SessionQuota host={host.id} data={data} openUsage={()=>{
      setRevision(v=>v+1);
      openScreen({screenId:"console",params:{tab:"stats",account:shown.id}});
    }}/>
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
    <ConsoleTheme.Provider value={props.theme}><AccountMeter key={JSON.stringify([agentId,composer.agent.model])}
      {...props} agentId={agentId} model={composer.agent.model}/></ConsoleTheme.Provider>:null;
  if (!data?.enabled) return null;
  const value = composer.agent.metadata.codexConsoleAccountId;
  const id = typeof value === "string" ? value : "gateway";
  if (!choices.some(c => c.value === id)) choices.push({ value: id, label: t("choice.fallback"), description: t("choice.invalid") });
  return <Select title={t("choice.draft")} icon={id === "gateway" ? "Route" : "UserRound"} value={id} options={choices}
    onValueChange={({ value }) => composer.setMetadata({ codexConsoleAccountId: value === "gateway" ? null : value })} />;
}
