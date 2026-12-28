import { Icon, ProviderIcon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { matchesSource } from "../shared/identity.ts";
import type { Account, Dashboard, QuotaWindow, Source } from "../shared/types.ts";
import { useActions, useDashboard } from "./data.ts";
import { useTranslation } from "@getpaseo/plugin/client";
import { AppearancePanel } from "./appearance.tsx";
import { accountMessages } from "./accountMessages.ts";
import { accountName, useFormat } from "./format.ts";
import { displayed, windowMeter } from "./pace.ts";
import { Bar, Button, Notice, ui, Pending, useTheme } from "./ui.tsx";
import { PriceLink } from "./priceLink.tsx";
import { messages } from "./messages.ts";
import { ResetNote } from "./resetNote.tsx";

type Actions = ReturnType<typeof useActions>;
type Filter = Source | "all";
const filters: Filter[] = ["all", "codex", "codex-plus", "magpie"];

function Meter({ period, now, hint }: { period: QuotaWindow; now: number; hint?: Dashboard["resetHint"] }) {
  const { t } = useTranslation(accountMessages);
  const { duration, percent, resetLabel } = useFormat();
  const { c, tiny, small } = useTheme();
  const { value, tone, marker, ahead } = windowMeter(period, period.minutes, now, hint);
  const reset = resetLabel(period.resetAt, now);
  const color = tone === "danger" ? c.statusDanger : tone === "warning" ? c.statusWarning : c.accent;
  return (
    <View style={{ flex: 1, minWidth: 116, gap: 6 }}>
      <View style={ui.row}>
        <Text style={{ ...ui.grow, fontSize: small, color: c.foregroundMuted }}>
          {t("quota.remaining", { duration: duration(period.minutes) })}
        </Text>
        <Text style={{ ...ui.num, fontSize: small, color: (value ?? 100) < 50 ? color : c.foreground, fontWeight: "600" }}>{value === null ? "—" : percent(value)}</Text>
      </View>
      <View accessibilityRole="progressbar" accessibilityLabel={t("quota.accessibility", { duration: duration(period.minutes) })}
        accessibilityValue={value === null ? { text: t("quota.pending") } : { min: 0, max: 100, now: value }}>
        <Bar value={value ?? 0} color={color} />
        {marker !== undefined ? <View style={{ position: "absolute", left: `${marker * 100}%`, marginLeft: -1, top: -2,
          width: 2, height: 9, borderRadius: 1, backgroundColor: c.foreground }} /> : null}
      </View>
      {reset ? <Text style={{ ...ui.num, fontSize: tiny, color: c.foregroundMuted }}>{reset}</Text> : null}
      {ahead ? <Text style={{ ...ui.num, fontSize: tiny, color: ahead >= 20 ? c.statusDanger : c.statusWarning }}>
        {t("quota.pace.ahead", { count: ahead })}
      </Text> : null}
    </View>
  );
}

function Badge({ label, icon, color }: { label: string; icon?: string; color?: string }) {
  const { c, tiny } = useTheme();
  return <View style={{ ...ui.row, gap: 4, maxWidth: "100%", borderRadius: 14, backgroundColor: c.surface2, paddingHorizontal: 8, paddingVertical: 4 }}>
    {icon ? <Icon name={icon} size={tiny + 1} color={color ?? c.foregroundMuted} /> :
      <View style={{ width: 6, height: 6, backgroundColor: color ?? c.foregroundMuted, borderRadius: 3 }} />}
    <Text numberOfLines={1} style={{ color: color ?? c.foreground, fontSize: tiny, flexShrink: 1 }}>{label}</Text>
  </View>;
}

function IconAction({ icon, label, selected, onPress }: {
  icon: string; label: string; selected: boolean; onPress: () => void;
}) {
  const { c } = useTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: selected }}
    onPress={onPress} hitSlop={3} style={({ pressed }) => ({
      width: 28, height: 28, borderRadius: 7, justifyContent: "center", alignItems: "center",
      backgroundColor: pressed || selected ? c.surface2 : "transparent",
    })}>
    <Icon name={icon} size={icon === "Ellipsis" ? 18 : 15} color={selected ? c.foreground : c.foregroundMuted} />
  </Pressable>;
}

type CardProps = { account: Account; data: Dashboard; actions: Actions; now: number; showUsage:(id:string)=>void };

function VisibilitySwitch({ account, actions, visible, name }: {
  account: Account; actions: Actions; visible: boolean; name?: string;
}) {
  const { t } = useTranslation(accountMessages);
  const { c, small } = useTheme();
  const { action, pending, run } = actions;
  const busy = action?.type === "edit" && action.id === account.id && !!action.visibility;
  return <Pressable accessibilityRole="switch" accessibilityLabel={name ? t("visibility.showAccount", { account: name }) : t("visibility.show")}
    aria-checked={visible} accessibilityState={{ checked: visible, disabled: pending, busy }} disabled={pending}
    onPress={() => run({ type: "edit", id: account.id, visibility: visible ? "hide" : "show" })}
    style={{ ...ui.row, minHeight: 40, minWidth: 40, justifyContent: "flex-end", opacity: busy ? 0.55 : 1 }}>
    {!name ? <Text style={{ ...ui.grow, fontSize: small, color: c.foreground }}>{t("visibility.show")}</Text> : null}
    <View style={{ width: 34, padding: 3, borderRadius: 11, backgroundColor: visible ? c.accent : c.border,
      alignItems: visible ? "flex-end" : "flex-start" }}>
      <View style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: visible ? c.accentForeground : c.foregroundMuted }} />
    </View>
  </Pressable>;
}

function VisibilityList({ data, actions, compact }: { data: Dashboard; actions: Actions; compact: boolean }) {
  const { t } = useTranslation(accountMessages);
  const { c, small, base } = useTheme();
  const { sources, planName } = useFormat();
  const hidden = new Set(data.hiddenAccounts?.map(a => a.id));
  const all = [...data.accounts, ...(data.hiddenAccounts ?? [])].sort((a, b) =>
    (a.priority ?? Infinity) - (b.priority ?? Infinity) || a.id.localeCompare(b.id));
  return <View style={{ ...ui.panel, borderColor: c.border, backgroundColor: c.surface1, gap: 0, paddingVertical: 4 }}>
    {all.map((account, index) => {
      const name = accountName(account, all);
      const contact = account.email ?? account.label;
      const source = account.sources.map(id => id === "codex-plus" && account.defaultHidden ?
        t("visibility.sourceOff") : sources[id]).join(" / ");
      const details = [!name.includes(contact) && contact, account.workspace && !name.includes(account.workspace) && account.workspace,
        planName(account.plan), source].filter(Boolean).join(" · ");
      const follow = <Button compact icon="Undo2" label={t("visibility.follow")} disabled={actions.pending || !account.visibility}
        accessibilityLabel={t("visibility.followAccount", { account: name })}
        onPress={() => actions.run({ type: "edit", id: account.id, visibility: "auto" })} />;
      return <View key={account.id} style={{ ...ui.row, paddingVertical: 10, borderTopColor: c.border, borderTopWidth: index ? 1 : 0 }}>
        <View style={{ ...ui.grow, gap: 4, alignItems: "flex-start" }}>
          <Text selectable style={{ color: c.foreground, fontSize: base, fontWeight: "600" }}>{name}</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: small }}>{details}</Text>
          {compact && account.visibility ? follow : null}
        </View>
        {!compact ? follow : null}
        <VisibilitySwitch account={account} actions={actions} visible={!hidden.has(account.id)} name={name} />
      </View>;
    })}
  </View>;
}

function AccountOptions({ account, data, actions }: CardProps) {
  const { t } = useTranslation(accountMessages);
  const { sources, statuses } = useFormat();
  const { c, small } = useTheme();
  const { run, pending, action } = actions;
  const { id, priority, kind } = account;
  const total = data.accounts.length + (data.hiddenAccounts?.length ?? 0);
  const [draft, setDraft] = useState<string>();
  const shown = data.displayId === id;
  const changed = draft !== undefined && draft.trim() !== (account.note ?? "");
  const editing = action?.type === "edit" && action.id === id;
  const save = () => {
    if (changed && !pending) run({ type: "edit", id, note: draft.trim() }, { onSuccess: () => setDraft(undefined) });
  };
  return (
    <View style={{ gap: 10, padding: 10, borderRadius: 8, backgroundColor: c.surface2 }}>
      <VisibilitySwitch account={account} actions={actions} visible />
      <View style={ui.wrap}>
        <TextInput accessibilityLabel={t("note.label")} maxLength={40} placeholder={t("note.add")} value={draft ?? account.note ?? ""}
          editable={!pending} onChangeText={setDraft} autoCapitalize="none" autoCorrect={false}
          returnKeyType="done" onSubmitEditing={save} placeholderTextColor={c.foregroundMuted}
          style={{ minHeight: 32, paddingHorizontal: 8, flexGrow: 1, flexBasis: 140, flexShrink: 1, fontSize: small,
            color: c.foreground, borderRadius: 7, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface0 }} />
        <Button compact label={changed && !draft.trim() ? t("note.clear") : t("note.save")}
          primary={changed} busy={editing && action.note !== undefined} disabled={!changed || pending} onPress={save} />
      </View>
      {priority && total > 1 ? <View style={ui.wrap}>
        <Text style={{ ...ui.num, color: c.foregroundMuted, fontSize: small }}>{t("account.priority", { position: priority, total })}</Text>
        <Button compact label={t("action.moveUp")} icon="ArrowUp" disabled={pending || priority <= 1}
          onPress={() => run({ type: "edit", id, move: "up" })} />
        <Button compact label={t("action.moveDown")} icon="ArrowDown" disabled={pending || priority >= total}
          onPress={() => run({ type: "edit", id, move: "down" })} />
      </View> : null}
      <View style={ui.wrap}>
        {kind === "chatgpt" || shown ? <Button compact icon="PanelLeft" disabled={pending}
          label={shown ? t("action.autoSidebar") : t("action.showSidebar")} onPress={() => run({ type: "display", id: shown ? null : id })} /> : null}
        {kind === "chatgpt" && data.enabled ? <Button compact icon={account.excluded ? "ShieldCheck" : "ShieldOff"}
          label={account.excluded ? t("action.include") : t("action.exclude")} disabled={pending}
          busy={action?.type === "exclude" && action.id === id}
          onPress={() => run({ type: "exclude", id, excluded: !account.excluded })} /> : null}
        {data.enabled && data.defaultId !== id && account.status === "ready" ?
          <Button compact icon="Star" label={t("action.default")} disabled={pending}
            busy={action?.type === "select" && action.id === id}
            onPress={() => run({ type: "select", id })} /> : null}
        {data.enabled && data.defaultId === id && data.rotation ?
          <Button compact icon="Shuffle" label={t("action.autoDefault")} disabled={pending}
            onPress={() => run({ type: "select", id: null })} /> : null}
      </View>
      {account.sourceStatus?.length ? <View style={ui.wrap}>
        {account.sourceStatus.map(item => <Badge key={item.source} label={t("account.sourceStatus", { source: sources[item.source], status: statuses[item.status] })}
          color={item.status === "ready" ? c.statusSuccess : item.status === "disabled" ? c.foregroundMuted : c.statusWarning} />)}
      </View> : null}
    </View>
  );
}

function AccountCard(props: CardProps) {
  const { t } = useTranslation(accountMessages);
  const { sources, statuses, stamp, planName } = useFormat();
  const { account, data, actions, now } = props;
  const { c, small, tiny, base } = useTheme();
  const [open, setOpen] = useState(false);
  const [paceHint, setPaceHint] = useState(false);
  const pinned = data.enabled && data.defaultId === account.id;
  const recommended = data.enabled && data.rotation && !data.defaultId && data.recommendedId === account.id;
  const ready = account.status === "ready";
  const key = account.kind === "api-key";
  const name = accountName(account, data.accounts);
  const contact = account.email ?? account.label;
  const details = [!name.includes(contact) ? contact : null,
    account.workspace && !name.endsWith(" · " + account.workspace) ? account.workspace : null].filter(Boolean).join(" · ");
  const { run, pending, action } = actions;
  const tone = ready ? c.statusSuccess : account.status === "disabled" ? c.foregroundMuted : c.statusWarning;
  return (
    <View style={{ ...ui.panel, flexGrow: 1, backgroundColor: c.surface1, borderColor: pinned ? c.statusSuccess : c.border }}>
      <View style={ui.row}>
        <View style={{ width: 38, height: 38, backgroundColor: c.surface2, borderRadius: 19, justifyContent: "center", alignItems: "center" }}>
          {key ? <Icon name="KeyRound" size={16} color={c.foreground} /> :
            <Text style={{ fontSize: base, fontWeight: "600", color: c.foreground }}>{Array.from(name)[0]?.toUpperCase()}</Text>}
        </View>
        <View style={{ ...ui.grow, gap: 4 }}>
          <Text selectable style={{ color: c.foreground, fontSize: base, fontWeight: "600" }}>{name}</Text>
          {details ? <Text selectable style={{ color: c.foregroundMuted, fontSize: small }}>{details}</Text> : null}
        </View>
        {pinned ? <Badge label={t("account.default")} icon="Star" color={c.statusSuccess} /> : null}
        <IconAction label={t("action.configure", { account: name })} icon={open ? "X" : "Ellipsis"} selected={open} onPress={() => setOpen(!open)} />
      </View>
      <View style={ui.wrap}>
        <Badge label={statuses[account.status]} color={tone} />
        {key || account.plan ? <Badge label={key ? t("account.apiKey") : planName(account.plan)!} icon={key ? "KeyRound" : "Sparkles"} /> : null}
        {open && account.sourceStatus?.length ? null : account.sources.map(source => {
          const state = account.sourceStatus?.find(item => item.source === source)?.status;
          const problem = state && state !== "ready" && state !== account.status;
          return <Badge key={source} label={problem ? t("account.sourceStatus", { source: sources[source], status: statuses[state] }) : sources[source]}
            color={problem ? c.statusWarning : undefined} icon={source === "magpie" ? "Bird" : source === "codex-plus" ? "Layers" : "Terminal"} />;
        })}
        {data.displayId === account.id ? <Badge label={t("account.pinned")} icon="PanelLeft" color={c.statusSuccess} /> : null}
        {recommended ? <Badge label={t("account.preferred")} icon="Shuffle" color={c.statusSuccess} /> : null}
        {data.enabled && account.excluded ? <Badge label={t("account.excluded")} icon="ShieldOff" /> : null}
      </View>
      {open ? <AccountOptions {...props} /> : null}
      {account.windows.length ? <View style={{ borderTopWidth: 1, borderColor: c.border, paddingTop: 6, gap: 6 }}>
        <View style={{ ...ui.row, gap: 3 }}>
          <Text style={{ fontSize: tiny, fontWeight: "600", color: c.foregroundMuted }}>{t("quota.title")}</Text>
          {account.windows.some(w => w.resetAt && w.resetAt > now) ?
            <IconAction label={t("quota.pace.details")} icon="Info" selected={paceHint} onPress={() => setPaceHint(!paceHint)} /> : null}
        </View>
        <View style={{ ...ui.wrap, gap: 16, alignItems: "flex-start" }}>
          {account.windows.map((period, index) => <Meter key={index} period={period} now={now} hint={data.resetHint} />)}
        </View>
        {paceHint ? <Notice>{t("quota.pace.hint")}</Notice> : null}
        <ResetNote account={account} hint={data.resetHint} now={now} />
      </View> :
        !account.error && ready && key ? <Notice icon="Gauge">{t("account.apiUsage")}</Notice> : null}
      {account.error ? <Notice warning icon="TriangleAlert">{account.error}</Notice> :
        account.status === "expired" ? <Notice warning>{t("account.signIn")}</Notice> : null}
      {account.cooldownUntil && account.cooldownUntil > now ? <View style={ui.wrap}>
        <Text style={{ ...ui.num, color: c.statusWarning, fontSize: small }}>{t("account.cooldown", { time: stamp(account.cooldownUntil) })}</Text>
        <Button compact label={t("action.clearCooldown")} icon="TimerReset" disabled={pending}
          onPress={() => run({ type: "edit", id: account.id, clearCooldown: true })} />
      </View> : null}
      <View style={{ ...ui.wrap, marginTop: "auto" }}>
        {account.updatedAt ? <Text style={{ fontSize: tiny, color: c.foregroundMuted }}>{t("account.updated", { time: stamp(account.updatedAt) })}</Text> : null}
        <View style={{ flexGrow: 1 }} />
        <Button icon="ChartColumn" primary label={t("action.usage")} accessibilityLabel={t("action.usageFor",{account:name})}
          onPress={()=>props.showUsage(account.id)}/>
        {!key && (ready || account.status === "limited") && data.proxy ?
          <Button compact icon="RefreshCw" label={t("action.refresh")} accessibilityLabel={t("action.refreshAccount", { account: name })}
            disabled={pending || actions.refreshing} busy={action?.type === "refresh" && action.id === account.id}
            onPress={() => run({ type: "refresh", id: account.id })} /> : null}
      </View>
    </View>
  );
}

function ProxyStatus({ proxy }: { proxy: string | null }) {
  const { t } = useTranslation(accountMessages);
  const { c, small } = useTheme();
  return (
    <View style={{ ...ui.row, flexShrink: 1 }}>
      <Icon name={proxy ? "ShieldCheck" : "ShieldAlert"} size={15} color={proxy ? c.statusSuccess : c.statusWarning} />
      <Text style={{ color: c.foregroundMuted, fontSize: small, flexShrink: 1 }}>
        {proxy ? t("proxy.address", { address: proxy }) : t("proxy.disabled")}
      </Text>
    </View>
  );
}

function Setting({ label, detail, children, first }: {
  label: string; detail?: string; children: ReactNode; first?: boolean;
}) {
  const { c, base, small } = useTheme();
  return <View style={{ ...ui.wrap, gap: 12, justifyContent: "space-between",
    paddingTop: first ? 0 : 12, borderTopColor: c.border, borderTopWidth: first ? 0 : 1 }}>
    <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 250, gap: 5 }}>
      <Text style={{ color: c.foreground, fontSize: base, fontWeight: "600" }}>{label}</Text>
      {detail ? <Text style={{ fontSize: small, color: c.foregroundMuted, lineHeight: small + 6 }}>{detail}</Text> : null}
    </View>
    <View style={{ ...ui.wrap, maxWidth: "100%" }}>{children}</View>
  </View>;
}

function Threshold({ value, actions }: { value: number; actions: Actions }) {
  const { t } = useTranslation(accountMessages);
  const { c, small } = useTheme();
  const [draft, setDraft] = useState<string>();
  const shown = draft ?? String(value);
  const valid = /^\d{1,2}$/.test(shown) && Number(shown) <= 50;
  const save = (threshold: number) => actions.run({ type: "policy", threshold }, { onSuccess: () => setDraft(undefined) });
  return <>
    <View style={{ ...ui.row, backgroundColor: c.surface0, borderColor: valid ? c.border : c.statusWarning,
      borderWidth: 1, borderRadius: 7, paddingHorizontal: 8 }}>
      <TextInput accessibilityLabel={t("settings.threshold.label")} keyboardType="number-pad" maxLength={2}
        value={shown} editable={!actions.pending} onChangeText={setDraft}
        style={{ ...ui.num, minHeight: 28, minWidth: 25, fontSize: small, color: c.foreground }} />
      <Text style={{ fontSize: small, color: c.foregroundMuted }}>%</Text>
    </View>
    <Button compact label={t("settings.threshold.apply")} primary={valid && Number(shown) !== value}
      disabled={!valid || Number(shown) === value || actions.pending} onPress={() => save(Number(shown))} />
    {value > 0 ? <Button compact label={t("settings.threshold.off")} disabled={actions.pending} onPress={() => save(0)} /> : null}
  </>;
}

function EventLog({ data, refresh, busy }: { data: Dashboard; refresh: () => void; busy: boolean }) {
  const { t } = useTranslation(accountMessages);
  const { stamp } = useFormat();
  const { c, small, tiny } = useTheme();
  const [expanded, setExpanded] = useState(false);
  function name(id: string) {
    if (data.hiddenIds?.includes(id)) return t("visibility.hidden");
    const found = data.accounts.find(a => a.id === id);
    return found ? accountName(found, data.accounts) : t("events.removed", { suffix: id.slice(-6) });
  }
  const events = [...data.events].sort((a,b) => b.time - a.time);
  return (
    <View style={{ ...ui.panel, backgroundColor: c.surface1, borderColor: c.border }}>
      <Setting first label={t("events.title")} detail={!events.length ? t("events.empty") : undefined}>
        <Button compact icon="RefreshCw" label={t("events.refresh")} onPress={refresh} busy={busy} />
      </Setting>
      {(expanded ? events : events.slice(0, 5)).map(({ time, agent, from, to, reason }, i) => {
        const path = [from && name(from), to && to !== from && name(to)].filter(Boolean).join(" → ");
        return <View key={time + ":" + i} style={{ ...ui.row, borderTopWidth: 1, borderColor: c.border, paddingTop: 10 }}>
          <Icon name={from && to ? "ArrowLeftRight" : "Route"} color={c.foregroundMuted} size={15} />
          <View style={{ ...ui.grow, gap: 5 }}>
            <Text selectable style={{ color: c.foreground, fontSize: small }}>{[reason, path].filter(Boolean).join(" · ")}</Text>
            <Text selectable style={{ ...ui.num, fontSize: tiny, color: c.foregroundMuted }}>{t("events.when", { time: stamp(time), agent })}</Text>
          </View>
        </View>;
      })}
      {events.length > 5 ? <Button compact label={expanded ? t("events.collapse") : t("events.showAll", { count: events.length })}
        onPress={() => setExpanded(!expanded)} /> : null}
    </View>
  );
}

const strategies: Dashboard["strategy"][] = ["balance", "reset", "priority"];
const refreshModes: Dashboard["refreshMode"][] = ["manual", "shown", "all"];

export function Routing({ host, openAccounts, showUsage }: { host: string; openAccounts: () => void; showUsage: (id:string) => void }) {
  const { t: common } = useTranslation(messages);
  const { t } = useTranslation(accountMessages);
  const { c } = useTheme();
  const { data, isPending, isFetching, refetch } = useDashboard(host, undefined, 30_000);
  const actions = useActions(host);
  const { run, pending, action, error } = actions;
  if (isPending) return <Pending />;
  if (!data) return <Button label={t("settings.retry")} onPress={() => void refetch()} />;
  const hidden = (id?: string | null) => data.hiddenAccounts?.find(a => a.id === id);
  const fixed = data.accounts.find(a => a.id === data.defaultId);
  const hiddenDefault = hidden(data.defaultId);
  const shown = displayed(data);
  const recommended = data.accounts.find(a => a.id === data.recommendedId);
  const next = recommended || hidden(data.recommendedId) ? t("settings.strategy.preferred", {
    account: recommended ? accountName(recommended, data.accounts) : t("visibility.hidden"),
  }) : t("settings.strategy.none");
  const panel = { ...ui.panel, borderColor: c.border, backgroundColor: c.surface1 };
  return (
    <ScrollView style={ui.grow} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 14, paddingBottom: 24 }}>
      <ProxyStatus proxy={data.proxy} />
      {!data.proxy ? <Button label={t("action.rescan")} onPress={() => void refetch()} /> : null}
      {error ? <Notice warning>{error}</Notice> : null}
      <View style={panel}>
        <Setting first label={t("settings.sidebar.title")} detail={t(data.displayId ? "settings.sidebar.pinned" : "settings.sidebar.auto", {
          account: hidden(data.displayId) ? t("visibility.hidden") : shown ? accountName(shown, data.accounts) : t("settings.sidebar.unavailable"),
        })}>
          {data.displayId ? <Button compact label={t("settings.sidebar.reset")} disabled={pending}
            onPress={() => run({ type: "display", id: null })} /> : null}
          <Button compact label={t("settings.sidebar.manage")} icon="Users" onPress={openAccounts} />
        </Setting>
        <Setting label={t("settings.refresh.title")} detail={t("settings.refresh.hint")}>
          {refreshModes.map(mode =>
            <Button compact key={mode} selected={mode === data.refreshMode} label={t(`settings.refresh.${mode}`)}
              disabled={pending || (mode !== "manual" && !data.proxy)}
              onPress={() => run({ type: "policy", refreshMode: mode })} />)}
        </Setting>
        <Setting label={common("pricing")} detail={common("rateHint")}>
          <PriceLink/>
        </Setting>
        {shown ? <Setting label={t("settings.weekly.title")}
          detail={t("settings.weekly.hint")}>
          <Button compact label={t("settings.weekly.view")} icon="ChartColumn" onPress={()=>showUsage(shown.id)} />
        </Setting> : null}
      </View>
      <View style={panel}>
        <Setting first label={t("settings.independent.title")}
          detail={t("settings.independent.hint")}>
          <Button label={data.enabled ? t("settings.independent.disable") : t("settings.independent.enable")} busy={action?.type === "enable"}
            disabled={pending || (!data.enabled && !data.proxy)} onPress={() => run({ type: "enable", enabled: !data.enabled })} />
        </Setting>
        {data.enabled ? <>
          <Notice>{t("settings.independent.impact")}</Notice>
          <Setting label={t("settings.default.title")} detail={data.defaultId ? (fixed ? accountName(fixed, data.accounts) :
            t(hiddenDefault ? "visibility.hidden" : "settings.default.removed")) :
            data.rotation ? t("settings.rotation.title") : t("settings.default.unset")}>
            {data.defaultId && data.rotation ? <Button label={t("action.autoDefault")} icon="Shuffle" compact disabled={pending}
              onPress={() => run({ type: "select", id: null })} /> : null}
            <Button label={t("settings.default.choose")} compact onPress={openAccounts} />
          </Setting>
          {data.defaultId && (fixed ?? hiddenDefault)?.status !== "ready" ? <Notice warning>{t("settings.default.unavailable")}</Notice> : null}
          <Setting label={t("settings.rotation.title")} detail={t("settings.rotation.hint")}>
            <Button label={data.rotation ? t("settings.rotation.disable") : t("settings.rotation.enable")} icon="Shuffle" busy={action?.type === "rotation"}
              disabled={pending || (!data.rotation && !data.proxy)} onPress={() => run({ type: "rotation", rotation: !data.rotation })} />
          </Setting>
          {data.rotation ? <>
            <Setting label={t("settings.strategy.title")} detail={data.strategy === "priority" ? t("settings.strategy.orderHint", { summary: next }) : next}>
              {strategies.map(strategy =>
                <Button compact key={strategy} selected={strategy === data.strategy} label={t(`settings.strategy.${strategy}`)} disabled={pending}
                  onPress={() => run({ type: "policy", strategy })} />)}
            </Setting>
            <Setting label={t("settings.threshold.title")} detail={t("settings.threshold.hint")}>
              <Threshold value={data.threshold} actions={actions} />
            </Setting>
          </> : null}
        </> : null}
      </View>
      {data.enabled || data.events.length ? <EventLog data={data} refresh={() => void refetch()} busy={isFetching} /> : null}
      <AppearancePanel host={host} independent={data.enabled} />
    </ScrollView>
  );
}

export function Accounts({ host, width, compact, showUsage }: { host: string; width: number; compact: boolean; showUsage:(id:string)=>void }) {
  const { t } = useTranslation(accountMessages);
  const { sources, planName } = useFormat();
  const { c, small, base } = useTheme();
  const query = useDashboard(host, undefined, 30_000);
  const actions = useActions(host);
  const [source, setSource] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [managing, setManaging] = useState(false);
  const data = query.data;
  if (query.isPending) return <Pending />;
  if (!data) return <View style={{ gap: 12 }}>
    <Notice warning>{t("console.readFailed")}</Notice>
    <Button label={t("action.retry")} onPress={() => void query.refetch()} />
  </View>;
  const hidden = data.hiddenAccounts?.length ?? 0;
  const manage = hidden ? t("visibility.manageHidden", { count: hidden }) : t("visibility.manage");
  const error = actions.error || query.isError ? <Notice warning>{actions.error ?? t("console.refreshFailed")}</Notice> : null;
  if (managing) return <View style={{ ...ui.grow, gap: 10 }}>
    <View style={ui.row}>
      <Text style={{ ...ui.grow, color: c.foreground, fontWeight: "600", fontSize: base }}>{manage}</Text>
      <Button primary compact={compact} icon="Check" label={t("visibility.done")} onPress={() => setManaging(false)} />
    </View>
    <Text style={{ color: c.foregroundMuted, fontSize: small, lineHeight: small + 6 }}>{t("visibility.hint")}</Text>
    {error}
    <ScrollView style={ui.grow} contentContainerStyle={{ paddingBottom: 28 }}>
      <VisibilityList data={data} actions={actions} compact={compact} />
    </ScrollView>
  </View>;
  const needle = search.trim().toLowerCase();
  const matches = data.accounts.filter(a => [a.label, a.note, a.email, a.workspace, a.plan, planName(a.plan)].some(value => value?.toLowerCase().includes(needle)));
  const accounts = matches.filter(a => matchesSource(a, source)).sort((a,b) => (a.priority ?? Infinity) - (b.priority ?? Infinity));
  const count = data.accounts.filter(a => a.status === "ready").length;
  const available = t("console.available", { ready: count, total: data.accounts.length });
  const now = query.dataUpdatedAt || Date.now();
  const columns = !compact && width >= 820 ? 2 : 1;
  const { run, pending, action } = actions;
  return (
    <ScrollView style={ui.grow} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 28, gap: 12 }}>
      <View style={{ gap: 14 }}>
        {data.issues.map((issue, i) => <Notice key={i} warning>{issue}</Notice>)}
        {error}
        <View style={{ ...ui.wrap, justifyContent: "space-between" }}>
          <View style={{ ...ui.row, maxWidth: "100%" }}>
            <ProviderIcon provider="codex" size={28} color={c.foreground} />
            <View style={{ gap: 2, flexShrink: 1 }}>
              <Text style={{ fontSize: base, color: c.foreground, fontWeight: "600" }}>{t("console.title")}</Text>
              <Text style={{ ...ui.num, fontSize: small, color: c.foregroundMuted }}>
                {data.enabled && data.rotation ? t("console.withRotation", { available, strategy: t(`settings.strategy.${data.strategy}`) }) : available}
              </Text>
            </View>
          </View>
          <View style={{ ...ui.wrap, maxWidth: "100%" }}>
            {data.accounts.length || hidden ? <Button compact={compact} icon="Eye" label={manage}
              onPress={() => setManaging(true)} /> : null}
            <PriceLink compact={compact}/>
            <Button compact={compact} icon={compact ? undefined : "Scan"} label={t("action.rescan")} busy={query.isFetching && !pending} disabled={pending} onPress={() => void query.refetch()} />
            <Button compact={compact} icon={compact ? undefined : "RefreshCw"} label={t("action.refreshAll")} busy={action?.type === "refresh" && !action.id}
              disabled={pending || actions.refreshing || !data.proxy || !data.accounts.some(a => a.kind === "chatgpt" && (a.status === "ready" || a.status === "limited"))}
              onPress={() => run({ type: "refresh" })} />
          </View>
        </View>
        <ProxyStatus proxy={data.proxy} />
        {data.accounts.length ? <View style={{ ...ui.wrap, gap: 10, justifyContent: "space-between" }}>
          <View style={{ ...ui.wrap, maxWidth: "100%" }}>
            {filters.map(filter => <Button key={filter} compact={compact}
              label={t("console.sourceCount", { source: sources[filter], total: matches.filter(a => matchesSource(a, filter)).length })}
              selected={source === filter} onPress={() => setSource(filter)} />)}
          </View>
          <View style={{ ...ui.row, flexBasis: 200, flexGrow: 1, flexShrink: 1, maxWidth: compact ? undefined : 320, paddingHorizontal: 10, borderColor: c.border, borderWidth: 1, borderRadius: 8 }}>
            <Icon name="Search" color={c.foregroundMuted} size={14} />
            <TextInput value={search} onChangeText={setSearch} autoCapitalize="none" autoCorrect={false}
              accessibilityLabel={t("console.search")} placeholder={t("console.placeholder")} placeholderTextColor={c.foregroundMuted}
              style={{ ...ui.grow, fontSize: small, minHeight: 32, color: c.foreground }} />
          </View>
        </View> : null}
      </View>
      {!accounts.length?<View style={{ paddingVertical: 20, gap: 10, alignItems: "center" }}>
        <Icon name="Users" size={26} color={c.foregroundMuted} />
        <Text style={{ color: c.foregroundMuted, fontSize: base, textAlign: "center" }}>
          {data.accounts.length ? t("console.noMatches") : t(hidden ? "visibility.allHidden" : "console.noAccounts")}
        </Text>
        {data.accounts.length ? <Button label={t("action.clearFilters")} onPress={() => { setSource("all"); setSearch(""); }} /> : null}
      </View>:null}
      <View style={{flexDirection:'row',flexWrap:'wrap',gap:12,alignItems:'stretch'}}>
        {accounts.map(item=>
          <View key={item.id} style={{flexBasis:columns===2?'48%':'100%',flexGrow:1,minWidth:0}}>
            <AccountCard account={item} data={data} now={now} actions={actions} showUsage={showUsage}/>
          </View>)}
      </View>
    </ScrollView>
  );
}
