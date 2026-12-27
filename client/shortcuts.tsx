import {
  useAgent, useAgents, useComposer, type PluginComposerItemProps, type PluginComposerPillItemProps,
  type PluginComposerPillPopoverProps,
} from "@getpaseo/plugin/client";
import { ComposerPill, Icon, ScrollView, Select, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { Dashboard } from "../shared/types.ts";
import type { Sample } from "../shared/telemetry.ts";
import { useTelemetry } from "./useTelemetry.ts";
import { useAppearance } from "./appearance.tsx";
import { PageVisible, useActions, useDashboard, useStats } from "./data.ts";
import { accountName, providerName, useFormat } from "./format.ts";
import { useControls } from "./controlMessages.ts";
import { Bar, Button, ConsoleTheme, Notice, ui, useTheme } from "./ui.tsx";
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

function useSession(host: string, agentId: string) {
  const { t, locale } = useControls();
  const { tokens, percent } = useFormat();
  const running = useAgent(agentId, a => a.status === "running");
  const liveChildren = useAgents({ hosts: [host], where: a => a.parentAgentId === agentId && a.provider === "codex" });
  const dashboard = useDashboard(host, agentId, 30_000);
  const appearance = useAppearance(host);
  const thread = dashboard.data?.threadId;
  const stats = useStats(host, thread, !!thread);
  const telemetry = useTelemetry(host, { threadId: thread }, !!thread && (appearance.showContext || appearance.showSpeed));
  const samples = telemetry.data?.recent;
  const latest = samples?.at(-1);
  const current = stats.data?.sessions.find(s => s.threadId === thread);
  const children = thread ? stats.data?.sessions.filter(s => s.parentId === thread) ?? [] : [];
  const count = liveChildren.length || children.length;
  const usage = current?.contextUsed;
  const limit = current?.contextSize;
  const filled = usage != null && limit ? usage * 100 / limit : null;
  const context = usage == null ? "" : filled == null ? tokens(usage) : percent(filled);
  const speed = latest?.speed ?? current?.tokensPerSecond;
  const rate = speed == null ? "" : t("session.rate", { value: speed.toLocaleString(locale, { maximumFractionDigits: 1 }) });
  const provider = providerName(current?.provider);
  const refresh = () => {
    void dashboard.refetch();
    if (thread) {
      void stats.refetch();
      void telemetry.refetch();
    }
  };
  return {
    dashboard, thread, stats, current, children, liveChildren, count, context, filled,
    rate, provider, running, refresh, appearance, telemetry, latest,
  };
}

function Trends({ samples }: { samples: Sample[] }) {
  const { c, small, tiny } = useTheme();
  const { t, locale } = useControls();
  const { percent, stamp } = useFormat();
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState<number>();
  const dots = samples.slice(-20);
  const peak = Math.max(0, ...dots.map(d => d.speed ?? 0));
  if (dots.length < 2 || (!peak && !dots.some(d => d.input))) return null;
  const height = 80;
  const step = (width - 8) / (dots.length - 1);
  const series = [
    { color: c.accent, label: t("speed.generation"), values: dots.map(d => d.speed == null || !peak ? null : d.speed / peak) },
    { color: c.statusSuccess, label: t("speed.cache"), values: dots.map(d => d.input ? d.cached / d.input : null) },
  ];
  const focus = dots.find(d => d.at === at) ?? dots[dots.length - 1];
  const summary = (d: Sample) => [
    stamp(d.at),
    d.speed != null ? t(d.visibleOnly ? "speed.visibleRate" : "session.rate", { value: d.speed.toLocaleString(locale, { maximumFractionDigits: 1 }) }) : null,
    d.input ? t("speed.hit", { value: percent(d.cached * 100 / d.input) }) : null,
  ].filter(Boolean).join(" · ");
  return <View style={{ gap: 6 }}>
    <Text style={{ ...ui.num, fontSize: tiny, color: c.foregroundMuted }}>{summary(focus)}</Text>
    <View onLayout={event => setWidth(Math.round(event.nativeEvent.layout.width))}
      style={{ height: height + 8, overflow: "hidden", position: "relative" }}>
      {[0, 0.5, 1].map(n => <View key={n} style={{ position: "absolute", height: 1, left: 0, right: 0,
        top: 4 + n * height, backgroundColor: c.border }} />)}
      {width > 8 ? series.map(({ color, values }) => <View key={color} pointerEvents="none">
        {values.map((value, i) => {
          if (value == null) return null;
          const x = 4 + i * step, y = 4 + (1 - value) * height;
          const before = values[i - 1];
          const delta = before == null ? 0 : height * (before - value);
          const distance = Math.hypot(step, delta);
          const size = dots[i] === focus ? 7 : 3;
          return <View key={i} style={{ position: "absolute" }}>
            {before != null ? <View style={{ position: "absolute", height: 2, width: distance,
              left: x - step / 2 - distance / 2, top: y - delta / 2 - 1,
              backgroundColor: color, transform: [{ rotate: Math.atan2(delta, step) + "rad" }] }} /> : null}
            <View style={{ position: "absolute", top: y - size / 2, left: x - size / 2, width: size, height: size,
              borderRadius: size, backgroundColor: color }} />
          </View>;
        })}
      </View>) : null}
      {width > 8 ? dots.map((d, i) => <Pressable key={i} accessibilityRole="button" accessibilityLabel={summary(d)}
        onHoverIn={() => setAt(d.at)} onPress={() => setAt(d.at)} onFocus={() => setAt(d.at)}
        style={{ position: "absolute", left: 4 + i * step - step / 2, top: 0, bottom: 0, width: step }} />) : null}
    </View>
    <View style={ui.wrap}>{series.filter(s => s.values.some(n => n != null)).map(({ color, label }) =>
      <View key={label} style={ui.row}>
        <View style={{ width: 13, height: 3, backgroundColor: color }} />
        <Text style={{ fontSize: small, color: c.foregroundMuted }}>{label}</Text>
      </View>)}</View>
  </View>;
}

function Details({ agentId, host, close, openScreen, layout, switchAccount }: PluginComposerPillPopoverProps & { switchAccount: () => void }) {
  const { t, locale } = useControls();
  const { tokens, percent, stamp, modelName, shortQuota } = useFormat();
  const { c, base, small, tiny } = useTheme();
  const {
    dashboard, thread, stats, current, children, liveChildren, count, context, filled, rate, provider, running, refresh,
    appearance, telemetry, latest,
  } = useSession(host.id, agentId);
  const data = dashboard.data;
  const active = data?.enabled && data.managed ? data.accounts.find(a=>a.id===data.activeId) ?? resolved(data) : undefined;
  const usd = (value:number) => value.toLocaleString(locale,{style:"currency",currency:"USD",maximumFractionDigits:value<1?6:2});
  const parts = telemetry.data?.context;
  const breakdown = parts && parts.input + parts.output === current?.contextUsed ? [
    [t("context.fresh"), parts.input - parts.cached, c.accent],
    [t("context.cached"), parts.cached, c.statusSuccess],
    [t("context.reply"), parts.output - parts.reasoning, c.foregroundMuted],
    [t("session.reasoning"), parts.reasoning, c.statusWarning],
  ] as const : undefined;
  const metrics = current ? [
    [t("session.requests"), current.requests == null ? t("unknown") : current.requests.toLocaleString(locale)],
    [t("session.estimated"), current.cost == null ? t("session.unpriced") : current.unpricedTokens ?
      t("session.partial",{ amount:usd(current.cost) }) : usd(current.cost)],
    [t("session.input"), tokens(current.input)], [t("session.output"), tokens(current.output)],
    [t("session.cache"), current.input ? percent(100 * current.cached / current.input) : t("unknown")],
    [t("session.reasoning"), tokens(current.reasoning)],
  ] : [];
  const open = (tab: string) => {
    close();
    openScreen({ screenId: "console", params: { tab, ...(thread ? { thread } : {}) } });
  };
  const pending = dashboard.isPending || (!!thread && stats.isPending);
  return <View style={{ width: layout.compact ? "100%" : 344, flexShrink: 1, minHeight: 0 }}>
    <View style={{ ...ui.row, padding: 12, borderBottomWidth: 1, borderColor: c.border }}>
      <Icon name="Gauge" size={16} color={c.foreground} />
      <Text style={{ ...ui.grow, color: c.foreground, fontSize: base, fontWeight: "600" }} numberOfLines={1}>
        {[provider, current && modelName(current.model)].filter(Boolean).join(" · ") || t("session.usage")}
      </Text>
      {running ? <Text style={{ fontSize: small, color: c.statusSuccess }}>{t("session.running")}</Text> : null}
      <Pressable accessibilityRole="button" accessibilityLabel={t("session.refresh")} hitSlop={6}
        accessibilityState={{ busy: dashboard.isFetching || stats.isFetching || telemetry.isFetching }}
        disabled={dashboard.isFetching || stats.isFetching || telemetry.isFetching} onPress={refresh}>
        {dashboard.isFetching || stats.isFetching || telemetry.isFetching ? <ActivityIndicator color={c.accent} size={15} /> :
          <Icon name="RefreshCw" color={c.foregroundMuted} size={15} />}
      </Pressable>
    </View>
    <ScrollView style={{ flexShrink: 1, maxHeight: layout.compact ? undefined : 300 }} contentContainerStyle={{ padding: 12, gap: 12 }}>
      {active && data && appearance.showAccount ? <View style={{gap:5}}>
        <Text style={{color:c.foreground,fontSize:small}}>{accountName(active,data.accounts)}</Text>
        <Text style={{...ui.num,color:c.foregroundMuted,fontSize:small}}>{shortQuota(active,Date.now())||t("unknown")}</Text>
      </View>:null}
      {(dashboard.isError && !data) || (stats.isError && !current) ? <Button label={t("retry")} onPress={refresh} /> :
        pending ? <ActivityIndicator color={c.accent} /> : !current ? <Notice>{t("session.loading")}</Notice> : null}
      {current && context && appearance.showContext ? <View style={{ gap: 7 }}>
        <View style={ui.row}>
          <Text style={{ ...ui.grow, fontSize: small, fontWeight: "600", color: c.foreground }}>{t("session.context")}</Text>
          {current.contextSize && current.contextUsed != null ? <Text style={{ ...ui.num, fontSize: small, color: c.foregroundMuted }}>
            {t("session.size", { used: tokens(current.contextUsed), capacity: tokens(current.contextSize) })}
          </Text> : null}
          <Text style={{ ...ui.num, fontWeight: "600", color: c.foreground, fontSize: base }}>{context}</Text>
        </View>
        {filled === null ? null : <Bar value={filled} color={filled >= 85 ? c.statusDanger : filled >= 60 ? c.statusWarning : c.accent} />}
        {breakdown ? <>
          <View style={{ flexDirection: "row", borderRadius: 3, overflow: "hidden", height: 5 }}>
            {breakdown.map(([label, value, color]) => value > 0 ?
              <View key={label} style={{ flex: value, backgroundColor: color }} /> : null)}
          </View>
          <View style={ui.wrap}>
            {breakdown.map(([label, value, color]) => <View key={label} style={{ ...ui.row, gap: 5, minWidth: "46%" }}>
              <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} />
              <Text style={{ ...ui.num, color: c.foregroundMuted, fontSize: small }}>{label} · {tokens(value)}</Text>
            </View>)}
          </View>
        </> : null}
        {telemetry.data?.compactions ? <Text style={{ color: c.foregroundMuted, fontSize: tiny }}>
          {t("context.compactions", { value: telemetry.data.compactions.toLocaleString(locale) })}
        </Text> : null}
      </View> : null}
      {appearance.showSpeed && rate ? <View style={{ gap: 4 }}>
        <View style={ui.row}>
          <Icon name="Zap" size={14} color={c.accent} />
          <Text style={{ ...ui.num, color: c.foreground, fontSize: small, fontWeight: "600" }}>
            {t(latest?.speed != null ? latest.visibleOnly ? "speed.visible" : "speed.latest" : "session.average", { rate })}
          </Text>
        </View>
        {latest?.speed == null ? <Text style={{ color: c.foregroundMuted, fontSize: tiny }}>{t("session.averageHint")}</Text> : null}
        {latest?.ttft || latest?.turnTtft ? <Text style={{ ...ui.num, fontSize: tiny, color: c.foregroundMuted }}>
          {t(latest.ttft ? "speed.ttft" : "speed.turnTtft", { value: (latest.ttft ?? latest.turnTtft)!.toLocaleString(locale) })}
        </Text> : null}
      </View> : null}
      {appearance.showSpeed && telemetry.data ? <Trends samples={telemetry.data.recent} /> : null}
      {current ? <View style={{ gap: 7, paddingTop: 10, borderTopWidth: 1, borderColor: c.border }}>
        <Text style={{ fontWeight: "600", color: c.foreground, fontSize: small }}>{t("session.period")}</Text>
        {metrics.map(([name, value]) => <View style={ui.row} key={name}>
          <Text style={{ ...ui.grow, color: c.foregroundMuted, fontSize: small }}>{name}</Text>
          <Text style={{ ...ui.num, color: c.foreground, fontSize: small }}>{value}</Text>
        </View>)}
        <Text style={{ color: c.foregroundMuted, fontSize: tiny }}>{t("session.snapshot", { time: stamp(current.updatedAt) })}</Text>
        {current.unpricedTokens ? <Notice>{t("session.missingPrice",{ value:tokens(current.unpricedTokens) })}</Notice>:null}
      </View> : null}
      {count && appearance.showAgents ? <View style={{ gap: 6 }}>
        <Button label={t("session.children", { n: count.toLocaleString(locale) })} compact icon="Bot"
          onPress={() => open(liveChildren.length ? "agents" : "stats")} />
        {children.slice(0, 4).map(child => <View key={child.threadId} style={ui.row}>
          <Icon name="GitBranch" size={12} color={c.foregroundMuted} />
          <Text numberOfLines={1} style={{ ...ui.grow, color: c.foregroundMuted, fontSize: small }}>{modelName(child.model)} · {child.threadId.slice(-6)}</Text>
          <Text style={{ ...ui.num, color: c.foreground, fontSize: small }}>{[tokens(child.input + child.output),
            child.cost!=null ? child.unpricedTokens ? t("session.partial",{ amount:usd(child.cost) }) : usd(child.cost) : null].filter(Boolean).join(" · ")}</Text>
        </View>)}
      </View> : null}
    </ScrollView>
    <View style={{ ...ui.wrap, padding: 10, borderTopWidth: 1, borderColor: c.border, justifyContent: "space-between" }}>
      {appearance.showAccount && data?.enabled && data.managed ? <Button icon="UserRound" label={t("session.account")} onPress={switchAccount} /> : null}
      {appearance.showAccount && data?.enabled && !data.managed ? <Button icon="Route" label={t("session.manage")}
        onPress={()=>{close();openScreen({screenId:"console",params:{tab:"sessions",agent:agentId}})}} /> : null}
      <Button icon="ChartColumn" label={t("session.detail")} onPress={() => open("stats")} />
    </View>
  </View>;
}

function Popover(props: PluginComposerPillPopoverProps & { choose?: boolean }) {
  const [panel, setPanel] = useState({ choose: !!props.choose, visitedBoth: false });
  const select = (choose: boolean) => setPanel({ choose, visitedBoth: true });
  return <ConsoleTheme.Provider value={props.theme}>
    {panel.choose || panel.visitedBoth ? <PageVisible.Provider value={panel.choose}>
      <View style={{ display: panel.choose ? "flex" : "none", minHeight: 0, flexShrink: 1 }}>
        <QuickSwitch {...props} showUsage={() => select(false)} />
      </View>
    </PageVisible.Provider> : null}
    {!panel.choose || panel.visitedBoth ? <PageVisible.Provider value={!panel.choose}>
      <View style={{ display: panel.choose ? "none" : "flex", minHeight: 0, flexShrink: 1 }}>
        <Details {...props} switchAccount={() => select(true)} />
      </View>
    </PageVisible.Provider> : null}
  </ConsoleTheme.Provider>;
}

function AccountPopover(props: PluginComposerPillPopoverProps) {
  return <Popover {...props} choose />;
}

function Pill({ agentId, host, openPopover, openScreen, layout }: PluginComposerPillItemProps) {
  const { t, locale } = useControls();
  const { shortQuota } = useFormat();
  const { dashboard, stats, running, context, rate, provider, count, thread, liveChildren,
    appearance, latest, telemetry } = useSession(host.id, agentId);
  const previous = useRef(running);
  const refresh = thread ? stats.refetch : dashboard.refetch;
  useEffect(() => {
    if (previous.current && !running) {
      void refresh();
      if (thread && appearance.showSpeed) void telemetry.refetch();
    }
    previous.current = running;
  }, [running, refresh, thread, appearance.showSpeed, telemetry.refetch]);
  const data = dashboard.data;
  if (!data) return null;
  const managed = data.enabled && data.managed;
  const current = data.accounts.find(a => a.id === data.activeId);
  const next = resolved(data);
  const active = current ?? next;
  const name = active ? accountName(active, data.accounts) : t("choice.none");
  const fixed = data.agentChoice === undefined ? data.defaultId : data.agentChoice;
  const change = fixed && current && next && current.id !== next.id ? " → " + accountName(next, data.accounts) : "";
  const short = name.length > 24 ? name.slice(0, 12) + "…" + name.slice(-9) : name;
  const showContext = appearance.showContext && (appearance.showWhenNative || !data.nativeContext);
  const status = [showContext && context && t("session.contextLabel", { amount: context }),
    appearance.showSpeed && rate && t(latest?.speed != null ? latest.visibleOnly ? "speed.visible" : "speed.latest" : "session.average", { rate })].filter(Boolean);
  const children = appearance.showAgents && count ? t("session.children", { n: count.toLocaleString(locale) }) : "";
  const title = [appearance.showAccount && (managed ? name + change : t("choice.original")), provider, ...status,
    children, t("session.detail")].filter(Boolean).join(" · ");
  const label = layout.compact
    ? [showContext && context, appearance.showSpeed && rate, children && t("session.childCompact", { n: count.toLocaleString(locale) })]
    : [!managed && provider, ...status];
  const showPanel = showContext || appearance.showSpeed || (layout.compact && (children || (managed && appearance.showAccount)));
  return <>
    {appearance.showAccount && managed && !layout.compact ? <ComposerPill icon={data.proxy ? "UserRound" : "ShieldAlert"}
      label={[short + (change ? " →" : ""), shortQuota(active, Date.now())].filter(Boolean).join(" · ")}
      title={[name + change, shortQuota(active, Date.now()), t("choice.select")].filter(Boolean).join(" · ")}
      onPress={() => openPopover(AccountPopover)} /> : null}
    {showPanel ? <ComposerPill icon={showContext && context ? "Gauge" : "ChartColumn"} label={label.filter(Boolean).join(" · ") || t("session.usage")}
      title={title} onPress={() => openPopover(Popover)} /> : null}
    {children && !layout.compact ? <ComposerPill icon="Bot" label={children} title={t("session.openChildren")}
      onPress={() => liveChildren.length ? openScreen({ screenId: "console", params: { tab: "agents" } }) : openPopover(Popover)} /> : null}
  </>;
}

export function AgentAccount(props: PluginComposerPillItemProps) {
  const provider = useAgent(props.agentId, a => a.provider);
  return provider === "codex" ? <Pill {...props} /> : null;
}

export function DraftAccount({ host }: PluginComposerItemProps) {
  const { t } = useControls();
  const { showAccount } = useAppearance(host.id);
  const composer = useComposer();
  const { data } = useDashboard(host.id);
  const { choices } = useOptions(data, "draft");
  if (!showAccount || composer.agent.provider !== "codex" || composer.context === "agent" || !data?.enabled) return null;
  const value = composer.agent.metadata.codexConsoleAccountId;
  const id = typeof value === "string" ? value : "gateway";
  if (!choices.some(c => c.value === id)) choices.push({ value: id, label: t("choice.fallback"), description: t("choice.invalid") });
  return <Select title={t("choice.draft")} icon={id === "gateway" ? "Route" : "UserRound"} value={id} options={choices}
    onValueChange={({ value }) => composer.setMetadata({ codexConsoleAccountId: value === "gateway" ? null : value })} />;
}
