import type { PluginPopoverProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon, ProviderIcon, ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { Account, Dashboard } from "../shared/types.ts";
import { useActions, useDashboard } from "./data.ts";
import { accountName, useFormat } from "./format.ts";
import { useControls } from "./controlMessages.ts";
import { displayed, fitsCaption, quotaMeters, type Meter } from "./pace.ts";
import { Button, ConsoleTheme, Notice, ui, useTheme } from "./ui.tsx";
import { useAppearance } from "./appearance.tsx";
import { ResetNote } from "./resetNote.tsx";

const caption = { fontSize: 11, lineHeight: 14 };

function useQuotaLabels() {
  const { t, locale } = useControls();
  const amount = (value: number | null) => value === null ? t("unknown") :
    (value / 100).toLocaleString(locale, { style: "percent", maximumFractionDigits: value > 0 && value < 1 ? 1 : 0 });
  const reset = (ms: number | null) => {
    if (ms === null) return "";
    if (ms <= 0) return t("sidebar.resetNow");
    if (ms < 45_000) return t("sidebar.resetSoon");
    const value = (unit: number) => Math.round(ms / unit).toLocaleString(locale);
    if (ms < 3_600_000) return t("sidebar.resetMinutes", { amount: value(60_000) });
    if (ms < 86_400_000) return t("sidebar.resetHours", { amount: value(3_600_000) });
    return t("sidebar.resetDays", { amount: value(86_400_000) });
  };
  return { t, amount, reset };
}

function useNow(interval: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), interval);
    return () => clearInterval(timer);
  }, [interval]);
  return now;
}

function Gauge({ meter, compact = false }: { meter: Meter; compact?: boolean }) {
  const { c } = useTheme();
  const [width, setWidth] = useState(0);
  const { t, amount, reset: resetText } = useQuotaLabels();
  const { minutes, value, tone, marker, delta, ahead } = meter;
  const { duration } = useFormat();
  const label = minutes === 300 ? t("sidebar.five") : minutes === 10080 ? t("sidebar.week") : duration(minutes,true).toUpperCase();
  const reset = resetText(delta);
  const height = compact ? 6 : 4;
  const fill = tone === "danger" ? c.statusDanger : tone === "warning" ? c.statusWarning : c.accent;
  const color = tone === "danger" || tone === "warning" ? fill : c.foreground;
  const paceLabel = ahead ? t("sidebar.ahead", { amount: amount(ahead) }) : t("sidebar.paceNormal");
  const paceColor = !ahead ? c.statusSuccess : ahead >= 20 ? c.statusDanger : c.statusWarning;
  const title = <Text style={{ fontSize: 12, color: c.foregroundMuted, fontWeight: "600" }}>{label}</Text>;
  const ratio = <Text numberOfLines={1} style={{
    ...ui.num, fontSize: 12, color, textAlign: "right", width: compact ? 34 : undefined, fontWeight: compact ? "400" : "600",
  }}>{amount(value)}</Text>;
  const bar = <View style={{ position: "relative", height }}>
    <View style={{ height, borderRadius: height / 2, backgroundColor: value === null ? c.foreground : fill, opacity: value === null ? 0.08 : 0.16 }} />
    <View style={{ position: "absolute", width: `${value ?? 0}%`, height, borderRadius: height / 2, backgroundColor: fill }} />
    {marker !== undefined ? <View pointerEvents="none" style={{
      position: "absolute", left: `${marker * 100}%`, top: -2, bottom: -2, width: 2, marginLeft: -1,
      borderRadius: 1, backgroundColor: c.foreground, opacity: 0.55,
    }} /> : null}
  </View>;
  if (compact) return <View style={{ ...ui.row, ...ui.grow, gap: 6 }}>
    {title}<View style={{ flex: 1, minWidth: 16 }}>{bar}</View>{ratio}
  </View>;
  return <View style={{ ...ui.grow, gap: 4 }}>
    <View style={{ ...ui.row, justifyContent: "space-between" }}>{title}{ratio}</View>
    {bar}
    {reset ? <View onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ ...ui.row, gap: 4 }}>
      <Text numberOfLines={1} style={{ ...caption, color: c.foregroundMuted, flexShrink: 1 }}>{reset}</Text>
      {marker !== undefined && fitsCaption(reset, paceLabel, width) ?
        <Text numberOfLines={1} style={{ ...caption, color: paceColor, fontWeight: "500" }}>{paceLabel}</Text> : null}
    </View> : null}
  </View>;
}

export function QuotaRow({ account, data, actions, now, openUsage, session = false }: {
  account: Account; data: Dashboard; actions: ReturnType<typeof useActions>; now: number; openUsage: () => void;
  session?: boolean;
}) {
  const { c } = useTheme();
  const { t } = useControls();
  const { stamp, statuses, planName } = useFormat();
  const paceHint = t("sidebar.paceHint");
  const [hint, setHint] = useState(false);
  const name = accountName(account, data.accounts);
  const single = session || data.accounts.length === 1;
  const fixed = data.displayId === account.id;
  const shown = !session && displayed(data) === account;
  const saving = actions.action?.type === "display" && actions.action.id === account.id;
  const available = account.status === "ready" || account.status === "limited";
  const subscription = account.kind === "chatgpt";
  const canDisplay = subscription && (available || account.windows.length > 0);
  const periods = quotaMeters(account, now, data.resetHint);
  const hasPace = periods.some(p => p.marker !== undefined);
  const details = [account.kind === "api-key" ? t("apiKey") : planName(account.plan), account.status !== "ready" && statuses[account.status]]
    .filter(Boolean).join(" · ");
  return <View style={{
    gap: 6, paddingVertical: single ? 4 : 8, paddingHorizontal: single ? 2 : 8, borderRadius: 8,
    backgroundColor: shown && !single ? c.surface2 : undefined,
  }}>
    <View style={{ ...ui.row, gap: 6 }}>
      <View style={{
        width: 6, height: 6, borderRadius: 3,
        backgroundColor: account.status === "ready" ? c.statusSuccess : account.status === "disabled" ? c.foregroundMuted : c.statusWarning,
      }} />
      <Text style={{ color: c.foreground, fontWeight: "600", fontSize: 13, flexShrink: 1 }}
        accessibilityLabel={name} selectable={session} numberOfLines={session ? undefined : 1} ellipsizeMode="middle">{name}</Text>
      {details ? <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, flexShrink: 2 }}>{details}</Text> : null}
      {hasPace ? <Pressable accessibilityRole="button" accessibilityLabel={paceHint} accessibilityState={{ expanded: hint }}
        hitSlop={5} onPress={() => setHint(!hint)}>
        <Icon name="Info" size={12} color={hint ? c.accent : c.foregroundMuted} />
      </Pressable> : null}
      <View style={{ flexGrow: 1 }} />
      {!session && (fixed || canDisplay) ?
        <Pressable accessibilityRole="button" accessibilityLabel={t("sidebar.showAccount", { name })}
          accessibilityState={{ selected: fixed, busy: saving, disabled: fixed || actions.pending }}
          disabled={fixed || actions.pending}
          style={s => ({
            ...ui.row, gap: 3, paddingHorizontal: 5, minWidth: 58, height: 26, borderRadius: 6, justifyContent: "center",
            backgroundColor: !fixed && (s.pressed || (s as { hovered?: boolean }).hovered) ? c.surface1 : undefined,
          })}
          onPress={() => actions.run({ type: "display", id: account.id })}>
          {saving ? <ActivityIndicator size={12} color={c.accent} /> :
            <Text style={{ ...caption, fontWeight: fixed ? "600" : "500", color: shown ? c.accent : c.foregroundMuted }}>
              {t(fixed ? "sidebar.assigned" : shown ? "sidebar.pin" : "sidebar.show")}
            </Text>}
        </Pressable> : null}
    </View>
    {session && account.email && !name.includes(account.email) ?
      <Text selectable style={{ ...caption, color:c.foregroundMuted }}>{account.email}</Text> : null}
    {canDisplay && periods.length ? <View style={{ flexDirection: "row", gap: 12 }}>
      {periods.map(meter => <Gauge key={meter.minutes} meter={meter} />)}
    </View> : null}
    <View style={{ ...ui.row, minHeight: 26 }}>
      <Text numberOfLines={1} style={{ ...caption, ...ui.num, ...ui.grow, color: c.foregroundMuted }}>
        {[account.updatedAt ? t("sidebar.updated", { time: stamp(account.updatedAt) }) : "", shown && !fixed ? t("sidebar.auto") : ""].filter(Boolean).join(" · ")}
      </Text>
      <Pressable accessibilityRole="button" accessibilityLabel={t("sidebar.usageFor", { name })} onPress={openUsage}
        style={s => ({
          ...ui.row, gap: 4, minHeight: 26, paddingHorizontal: 6, borderRadius: 6,
          backgroundColor: s.pressed || (s as { hovered?: boolean }).hovered ? c.surface1 : undefined,
        })}>
        <Icon name="ChartColumn" color={c.accent} size={13} />
        <Text style={{ color: c.accent, fontSize: 12, fontWeight: "500" }}>{t("sidebar.usage")}</Text>
      </Pressable>
    </View>
    {hasPace && hint ? <Text style={{ fontSize: 12, lineHeight: 17, color: c.foreground }}>{paceHint}</Text> : null}
    <ResetNote account={account} hint={data.resetHint} now={now} />
    {account.error ? <Notice warning>{account.error}</Notice> : null}
  </View>;
}

function Overview({ host, close, openScreen, width }: PluginPopoverProps & { width: number }) {
  const { c } = useTheme();
  const { t, locale } = useControls();
  const { data, isError, isPending, refetch } = useDashboard(host.id, undefined, 30_000);
  const actions = useActions(host.id);
  const now = useNow(30_000);
  const accounts = data?.accounts ?? [];
  const count = accounts.filter(a => a.status === "ready" || a.status === "limited").length;
  const numbers = { active: count.toLocaleString(locale), total: accounts.length.toLocaleString(locale) };
  const canRefresh = data?.proxy && accounts.some(a => a.kind === "chatgpt" && ["ready", "limited"].includes(a.status));
  const selected = displayed(data);
  const automatic = data?.displayId === null;
  const rows = <View style={{ gap: 4 }}>
    {accounts.map((account, index) => data ? <View key={account.id}
      style={{ borderTopColor: c.border, borderTopWidth: index ? 1 : 0 }}>
      <QuotaRow data={data} account={account} actions={actions} now={now} openUsage={() => {
        close();
        openScreen({ screenId: "console", params: { tab: "stats", account: account.id } });
      }} />
    </View> : null)}
  </View>;
  return <View style={{
    flexShrink: 1, minHeight: 0, gap: 8, padding: 12,
    width: width ? Math.max(278, Math.min(418, width - 2)) : 334,
  }}>
    <View style={{ ...ui.row, gap: 6 }}>
      <ProviderIcon provider="codex" size={15} color={c.foreground} />
      <Text style={{ fontSize: 13, color: c.foreground, fontWeight: "600" }}>{t("codex")}</Text>
      {accounts.length > 1 ? <Text accessibilityLabel={t("sidebar.count", numbers)}
        style={{ ...ui.num, fontSize: 12, color: c.foregroundMuted }}>{t("sidebar.ratio", numbers)}</Text> : null}
      <View style={{ flexGrow: 1 }} />
      <Button compact icon="CalendarClock" label={t("sidebar.resets")} onPress={() => {
        close(); openScreen({ screenId: "console", params: { tab: "resets" } });
      }} />
      <Pressable accessibilityRole="button" accessibilityLabel={t("sidebar.refresh")}
        disabled={!canRefresh || actions.refreshing} accessibilityState={{ busy: actions.refreshing, disabled: !canRefresh }}
        style={s => ({
          width: 26, height: 26, borderRadius: 6, alignItems: "center", justifyContent: "center",
          backgroundColor: s.pressed || (s as { hovered?: boolean }).hovered ? c.surface2 : undefined,
          opacity: canRefresh ? 1 : 0.45,
        })}
        onPress={() => actions.run({ type: "refresh" })}>
        {actions.refreshing ? <ActivityIndicator size="small" color={c.foregroundMuted} /> :
          <Icon name="RefreshCw" size={14} color={c.foregroundMuted} />}
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={t("sidebar.open")}
        style={{ ...ui.row, gap: 3, height: 26, paddingHorizontal: 8, borderRadius: 6, backgroundColor: c.surface2 }}
        onPress={() => { close(); openScreen({ screenId: "console", params: { tab: "accounts" } }); }}>
        <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>{t("sidebar.short")}</Text>
        <Icon name="ArrowUpRight" size={12} color={c.foregroundMuted} />
      </Pressable>
    </View>
    {isError && !data ? <Button label={t("retry")} onPress={() => void refetch()} /> : null}
    {data && !data.proxy ? <Notice warning>{t("sidebar.missingProxy")}</Notice> : null}
    {data?.displayId && !selected ? <Notice warning>{t("sidebar.missingAccount")}</Notice> : null}
    {actions.error ? <Notice warning>{actions.error}</Notice> : null}
    {isPending ? <ActivityIndicator color={c.foregroundMuted} /> : isError && !data ? null : !accounts.length ?
      <Notice>{t(data?.hiddenAccounts?.length ? "sidebar.allHidden" : "sidebar.signIn")}</Notice> :
      <ScrollView style={{ flexShrink: 1, maxHeight: 322 }}>{rows}</ScrollView>}
    {data && (accounts.length > 1 || !automatic) ?
      <View style={{ ...ui.row, borderTopWidth: 1, borderTopColor: c.border, paddingTop: 4 }}>
        <Pressable accessibilityRole="button" accessibilityState={{ selected: automatic }}
          accessibilityLabel={t(automatic ? "sidebar.pinCurrent" : "sidebar.restoreAuto")}
          disabled={actions.pending || (automatic && !selected)}
          style={{ ...ui.row, gap: 5, height: 24, paddingHorizontal: 8, borderRadius: 6, backgroundColor: automatic ? c.surface2 : undefined }}
          onPress={() => actions.run({ type: "display", id: automatic && selected ? selected.id : null })}>
          <Icon name="Sparkles" size={12} color={automatic ? c.accent : c.foregroundMuted} />
          <Text style={{ fontSize: 12, fontWeight: "500", color: automatic ? c.accent : c.foregroundMuted }}>
            {t(automatic ? "sidebar.automatic" : "sidebar.restoreAuto")}
          </Text>
        </Pressable>
      </View> : null}
  </View>;
}

function mobileLayout(layout: PluginSidebarItemProps["layout"]) {
  return layout.compact || layout.platform === "ios" || layout.platform === "android";
}

export function ConsoleEntry({ layout, currentScreen, openScreen }: PluginSidebarItemProps) {
  if (!mobileLayout(layout)) return null;
  return <SidebarRow icon="Gauge" active={currentScreen?.screenId === "console"}
    onPress={() => openScreen({ screenId: "console" })} />;
}

export function Sidebar({ host, currentScreen, openPopover, openScreen, theme, layout }: PluginSidebarItemProps) {
  const { t, amount } = useQuotaLabels();
  const { duration } = useFormat();
  const { data } = useDashboard(host.id, undefined, 60_000);
  const [width, setWidth] = useState(0);
  const now = useNow(60_000);
  const account = displayed(data);
  const periods = quotaMeters(account, now, data?.resetHint);
  const { colors: c } = theme;
  const title = account && data ? accountName(account, data.accounts) : t("codex");
  const OverviewPopover = useCallback((props: PluginPopoverProps) =>
    <ConsoleTheme.Provider value={props.theme}><Overview {...props} width={width} /></ConsoleTheme.Provider>, [width]);
  if (!useAppearance(host.id).showSidebar) return null;
  const mobile = mobileLayout(layout);
  const show = () => mobile ? openScreen({ screenId: "console", params: { tab: "accounts" } }) : openPopover(OverviewPopover);
  const summary = periods.length ? t("sidebar.summary", {
    name: title, limits: periods.map(m=>duration(m.minutes)+" "+amount(m.value)).join(" · "),
  }) : t("sidebar.open");
  return (
    <ConsoleTheme.Provider value={theme}>
      <Pressable accessibilityRole="button" accessibilityLabel={mobile && periods.length ? t("sidebar.open") + " · " + summary : summary}
        onPress={show} onLayout={event => setWidth(Math.round(event.nativeEvent.layout.width))}
        style={{
          ...ui.row, width: "100%", minHeight: mobile ? 44 : 28, gap: 10, paddingVertical: 4, paddingHorizontal: 8, borderRadius: 8,
          backgroundColor: currentScreen?.screenId === "console" ? c.surface2 : "transparent",
        }}>
        {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => <>
          {hovered || pressed ? <View pointerEvents="none" style={{
            position: "absolute", inset: 0, borderRadius: 8, backgroundColor: c.foreground, opacity: 0.05,
          }} /> : null}
          <ProviderIcon provider="codex" color={c.foregroundMuted} size={14} />
          {!periods.length ? <Text style={{ ...ui.grow, color:c.foregroundMuted, fontSize:12 }}>{t("sidebar.open")}</Text> : null}
          {periods.map(meter => <Gauge key={meter.minutes} meter={meter} compact />)}
        </>}
      </Pressable>
    </ConsoleTheme.Provider>
  );
}
