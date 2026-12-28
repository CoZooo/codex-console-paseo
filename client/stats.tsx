import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState, useContext, useLayoutEffect, useRef } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { PricingContext, PricingCoverage, PriceLink } from './priceLink.tsx'
import { auditRpc } from "../shared/contracts.ts";
import type { UsageRange } from "../shared/usageRange.ts";
import { RangePicker } from "./usageRange.tsx";
import { effectivePrice, priceFor, pricingKey, standardPrice } from "../shared/pricing.ts";
import type { Sample } from "../shared/telemetry.ts";
import { useTelemetry } from "./useTelemetry.ts";
import type { Dashboard, Price, SessionStat, UsageStats } from "../shared/types.ts";
import { hiddenAccountIds, PageVisible, useDashboard, useLastResult, useStats } from "./data.ts";
import { accountName, providerName, useFormat } from "./format.ts";
import { insightsMessages } from "./insightsMessages.ts";
import { WeeklyTrend } from "./weeklyTrend.tsx";
import { ResetNote } from "./resetNote.tsx";
import { SampleControls } from "./calibration.tsx";
import { Bar, Button, Notice, ui, Pending, useDelayedBusy, useTheme } from "./ui.tsx";

type Day = UsageStats["daily"][number] & { at?: number; end?: number };
type Billing = Pick<Day, "cost" | "requests" | "legacyTokens" | "unpricedTokens">;
type Filters = {
  range?: UsageRange;
  days: number; provider?: string; model?: string; accountId?: string; weekly?: boolean;
  scope?: "main" | "subagent";
};

function useInsights() {
  const { t, locale } = useTranslation(insightsMessages);
  const format = useFormat();
  const integer = (value: number) => value.toLocaleString(locale);
  const dayLabel = (day: string, full = false) => new Date(day + "T00:00:00Z").toLocaleDateString(locale, {
    month: "short", day: "numeric", timeZone: "UTC", ...(full ? { year: "numeric" } : {}),
  });
  const clock = (at: number) => new Date(at).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  const usd = (cost: number): string => {
    if (cost > 0 && cost < 0.000001) return "<" + usd(0.000001);
    return cost.toLocaleString(locale, { style: "currency", currency: "USD", maximumFractionDigits: cost < 1 ? 6 : 2 });
  };
  const estimate = (bill: Billing) => {
    if (bill.cost == null) return t(bill.unpricedTokens ? "common.unpriced" : "common.none");
    return bill.unpricedTokens ? t("common.partialCost", { cost: usd(bill.cost) }) : usd(bill.cost);
  };
  const requests = (bill: Billing) => {
    if (bill.legacyTokens && !bill.requests) return t("common.summaryOnly");
    const count = bill.requests ?? 0;
    return t(bill.legacyTokens ? "common.partialCalls" : "common.calls", { count, value: integer(count) });
  };
  return { ...format, t, locale, integer, dayLabel, clock, usd, estimate, requests, amount: format.tokens };
}

function Segments<T extends string | number>({ choices, selected, select, pending }: {
  choices: [T, string][]; selected: T; select: (value: T) => void; pending?: T;
}) {
  const { c, small } = useTheme();
  return (
    <View style={{ ...ui.wrap, gap: 2, backgroundColor: c.surface2, borderRadius: 9, padding: 3 }}>
      {choices.map(([id, label]) => (
        <Pressable key={id} accessibilityRole="button" accessibilityState={{ selected: selected === id, busy:pending===id }}
          onPress={() => select(id)} style={({ pressed }) => ({
            justifyContent: "center", minHeight: 28, borderRadius: 6, paddingHorizontal: 11,
            backgroundColor: id === selected ? c.surface0 : "transparent", opacity: pressed ? 0.65 : 1,
          })}>
          <Text style={{ fontSize: small, opacity:pending===id?0:1, fontWeight: id === selected ? "600" : "400",
            color: id === selected ? c.foreground : c.foregroundMuted }}>{label}</Text>
          {pending===id?<View style={{position:'absolute',left:0,right:0,alignItems:'center'}}>
            <ActivityIndicator size="small" color={c.accent}/>
          </View>:null}
        </Pressable>
      ))}
    </View>
  );
}

function Daily({ days, wide, calendarOnly = false }: { days: Day[]; wide: boolean; calendarOnly?: boolean }) {
  const { c, small, tiny, base } = useTheme();
  const { t, locale, integer, dayLabel, clock, stamp, amount, requests, estimate, usd, percent } = useInsights();
  const date = (d: Day, full = false) => d.at === undefined ? dayLabel(d.day, full) : full
    ? t("chart.span", { start: stamp(d.at), end: stamp(d.end ?? d.at + 3_600_000) })
    : (d.end ?? d.at) - d.at > 3_600_000 ? stamp(d.at) : clock(d.at);
  const [day, setDay] = useState<string>();
  const [mode, setMode] = useState<"trend" | "calendar">("calendar");
  const [selected, setSelected] = useState<"tokens" | "requests" | "cost" | "cache" | "speed" | "ttft">("tokens");
  const focus = days.find(d => d.day === day) ?? days.at(-1);
  if (!focus || days.length < 2) return null;
  const choices: [typeof selected, string][] = [["tokens", t("chart.metricTokens")]];
  if (days.some(d => d.requests)) choices.push(["requests", t("common.requests")]);
  if (days.some(d => d.cost != null)) choices.push(["cost", t("common.cost")]);
  if (days.some(d => d.input)) choices.push(["cache", t("chart.cache")]);
  if (days.some(d => d.speed != null)) choices.push(["speed", t("chart.speed")]);
  if (days.some(d => d.ttft != null)) choices.push(["ttft", t("chart.ttft")]);
  const metric = choices.some(([id]) => id === selected) ? selected : "tokens";
  const value = (day: Day) => metric === "cache" ? day.input && day.cached != null ? day.cached * 100 / day.input : 0 : day[metric] ?? 0;
  const format = (n: number) => metric === "cache" ? percent(n) : metric === "cost" ? usd(n)
    : metric === "ttft" ? t("chart.ms", { value: integer(Math.round(n)) })
    : metric === "speed" ? t("chart.tps", { value: n.toLocaleString(locale, { maximumFractionDigits: 1 }) }) : amount(n);
  const peak = Math.max(...days.map(value));
  const annual = days.length > 31 && days[0].at === undefined;
  const calendar = days.length > 7 && days[0].at === undefined;
  const weekdays = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2024, 0, 1 + i))
    .toLocaleDateString(locale, { weekday: "narrow", timeZone: "UTC" }));
  const both = calendar && wide && !calendarOnly;
  const start = calendar ? (new Date(days[0].day + "T00:00:00Z").getUTCDay() + 6) % 7 : 0;
  const weeks = Math.ceil((start + days.length) / 7);
  const green = c.statusSuccess;
  const heat = (n: number) => n && peak ? 0.16 + 0.84 * Math.ceil(Math.sqrt(n / peak) * 4) / 4 : 0;
  const summary = (d: Day) => [
    t("common.tokens", { value: integer(d.tokens) }), requests(d), estimate(d),
    metric === "speed" || metric === "ttft" || metric === "cache"
      ? metric === "cache" ? d.input ? format(value(d)) : t("common.none")
        : d[metric] != null ? format(value(d)) : t("common.none") : null,
  ].filter(Boolean).join(" · ");
  const interaction = (d: Day) => ({
    accessibilityRole: "button" as const,
    accessibilityLabel: date(d, true) + " · " + summary(d),
    accessibilityState: { selected: focus.day === d.day },
    onPress: () => setDay(d.day),
    onHoverIn: () => setDay(d.day),
    onFocus: () => setDay(d.day),
  });
  return (
    <View style={{ gap: 12 }}>
      <View style={{ ...ui.wrap, justifyContent: "space-between" }}>
        {choices.length > 1 ? <Segments choices={choices} selected={metric} select={setSelected} /> : null}
        {calendar && !annual && !both && !calendarOnly ? <Segments choices={[["calendar", t("chart.calendar")], ["trend", t("chart.trend")]]} selected={mode} select={setMode} /> : null}
        {calendarOnly ? <View style={{ ...ui.row, gap: 4 }}>
          <Text style={{ fontSize: tiny, color: c.foregroundMuted }}>{t("chart.less")}</Text>
          {[0, 1, 2, 3, 4].map(level => <View key={level} style={{ width: 10, height: 10, borderRadius: 2,
            backgroundColor: level ? green : c.surface2, opacity: level ? 0.16 + 0.21 * level : 1 }} />)}
          <Text style={{ fontSize: tiny, color: c.foregroundMuted }}>{t("chart.more")}</Text>
        </View> : null}
      </View>
      <Text style={{ ...ui.num, fontSize: small, color: c.foregroundMuted }} accessibilityLiveRegion="polite">
        {date(focus, true)} · <Text style={{ fontSize: base, fontWeight: "600", color: c.foreground }}>{summary(focus)}</Text>
      </Text>
      {annual ? (
        <ScrollView horizontal contentContainerStyle={{ gap: 3 }}>
          <View style={{ gap: 3, paddingTop: 22 }}>
            {weekdays.map((label, i) => <Text key={i} style={{ color: c.foregroundMuted, fontSize: tiny, height: 15 }}>{label}</Text>)}
          </View>
          {Array.from({ length: weeks }, (_, week) => {
            const dates = days.slice(Math.max(0, week * 7 - start), (week + 1) * 7 - start);
            const first = dates.find(d => d.day.endsWith("-01"));
            return <View key={week} style={{ gap: 3, width: 15 }}>
              <View style={{ height: 19, width: 60 }}>
                {first ? <Text style={{ fontSize: tiny, color: c.foregroundMuted }}>
                  {new Date(first.day + "T00:00:00Z").toLocaleDateString(locale, { month: "short", timeZone: "UTC" })}
                </Text> : null}
              </View>
              {Array.from({ length: 7 }, (_, i) => {
                const d = days[week * 7 + i - start];
                if (!d) return <View key={i} style={{ height: 15 }} />;
                const intensity = heat(value(d));
                return <Pressable key={i} {...interaction(d)} style={{ width: 15, height: 15, borderRadius: 3,
                  borderWidth: 1, borderColor: focus.day === d.day ? c.foreground : "transparent" }}>
                  <View style={{ flex: 1, borderRadius: 2, opacity: intensity || 1, backgroundColor: intensity ? green : c.surface2 }} />
                </Pressable>;
              })}
            </View>;
          })}
        </ScrollView>
      ) : <View style={{ flexDirection: "row", gap: 22 }}>
        {calendar && (calendarOnly || both || mode === "calendar") ? <View style={{ ...(both ? { width: 228 } : ui.grow), gap: 3 }}>
          <View style={{ ...ui.row, gap: 3 }}>
            {weekdays.map((label, index) =>
              <Text key={index} style={{ ...ui.grow, textAlign: "center", color: c.foregroundMuted, fontSize: tiny }}>{label}</Text>)}
          </View>
          {Array.from({ length: weeks }, (_, week) => (
            <View key={week} style={{ ...ui.row, gap: 3 }}>
              {Array.from({ length: 7 }, (_, weekday) => {
                const d = days[week * 7 + weekday - start];
                if (!d) return <View key={weekday} style={ui.grow} />;
                const intensity = heat(value(d));
                return (
                  <Pressable key={weekday} {...interaction(d)} style={{
                    ...ui.grow, minHeight: both ? 26 : 32, alignItems: "center", justifyContent: "center",
                    borderRadius: 5, borderWidth: 1, borderColor: d.day === focus.day ? c.foreground : "transparent",
                  }}>
                    <View style={{ position: "absolute", inset: 0, borderRadius: 4, opacity: intensity || 1,
                      backgroundColor: intensity ? green : c.surface2 }} />
                    <Text style={{ ...ui.num, fontSize: tiny, color: intensity >= 0.75 ? c.surface0 : c.foreground }}>
                      {integer(Number(d.day.slice(-2)))}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ))}
        </View> : null}
        {!calendarOnly && (both || !calendar || mode === "trend") ? <View style={{ ...ui.grow, gap: 5 }}>
          <Text style={{ ...ui.num, color: c.foregroundMuted, fontSize: tiny }}>{format(peak)}</Text>
          <View style={{ ...ui.row, height: 128, gap: 0, borderColor: c.border, borderTopWidth: 1, borderBottomWidth: 1 }}>
            {days.map(d => (
              <Pressable key={d.day} {...interaction(d)} style={{
                ...ui.grow, height: "100%", alignItems: "center", justifyContent: "flex-end", paddingHorizontal: 1,
                backgroundColor: d.day === focus.day ? c.surface2 : "transparent",
              }}>
                <View style={{ height: value(d) && peak ? Math.max(2, Math.round(126 * value(d) / peak)) : 0,
                  width: "92%", maxWidth: 38, borderTopLeftRadius: 3, borderTopRightRadius: 3,
                  backgroundColor: green, opacity: d.day === focus.day ? 1 : 0.55 }} />
              </Pressable>
            ))}
          </View>
          <View style={{ ...ui.row, justifyContent: "space-between" }}>
            {[days[0], days[Math.floor(days.length / 2)], days.at(-1)!].map((d, i) =>
              <Text key={i} style={{ ...ui.num, color: c.foregroundMuted, fontSize: tiny }}>{date(d)}</Text>)}
          </View>
        </View> : null}
      </View>}
    </View>
  );
}

function Activity({ host, filters, wide }: { host: string; filters: Filters; wide: boolean }) {
  const { t, integer, dayLabel, amount, estimate } = useInsights();
  const { c, base, small } = useTheme();
  const [length, setLength] = useState(30);
  const [open, setOpen] = useState(true);
  const { data:result, isError, refetch } = useStats(host, undefined, open, {
    days: length, scope: filters.scope, model: filters.model, provider: filters.provider, accountId: filters.accountId,
  });
  const {data,retained,params:previous}=useLastResult(host,result,{length,filters})
  const sameSelection=previous.filters.accountId===filters.accountId && previous.filters.model===filters.model
    && previous.filters.provider===filters.provider && previous.filters.scope===filters.scope
  const rows = data?.daily ?? [];
  const active = rows.filter(d => d.tokens > 0);
  const peak = active.reduce<Day | undefined>((best, day) => !best || day.tokens > best.tokens ? day : best, undefined);
  let current = 0, longest = 0;
  for (const day of rows) {
    current = day.tokens ? current + 1 : 0;
    longest = Math.max(longest, current);
  }
  return <View style={{ ...ui.panel, gap: 10, backgroundColor: c.surface1, borderColor: c.border }}>
    <View style={{ ...ui.wrap, justifyContent: "space-between" }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }}
        style={ui.row} onPress={() => setOpen(!open)}>
        <Icon name={open ? "ChevronUp" : "ChevronDown"} size={15} color={c.foregroundMuted} />
        <Text style={{ color: c.foreground, fontSize: base, fontWeight: "600" }}>{t("chart.activity")}</Text>
      </Pressable>
      {open ? <View style={ui.row}>
        {retained&&!isError?<ActivityIndicator size="small" color={c.accent}/>:null}
        <Segments choices={[30, 90, 365].map(n => [n, t("scope.days", { value: integer(n) })])}
          selected={previous.length} select={setLength} />
      </View> : null}
    </View>
    {open&&isError?<Button compact label={t("common.retry")} onPress={() => void refetch()} />:null}
    {open ? !data ? !isError && <View style={{minHeight:154,justifyContent:'center'}}><Pending /></View> :
      <View style={{gap:10,opacity:sameSelection?1:0}} accessibilityElementsHidden={!sameSelection}
        importantForAccessibility={sameSelection?'auto':'no-hide-descendants'} pointerEvents={retained?'none':'auto'}>
        <View style={{ ...ui.wrap, gap: 12 }}>
          {[
            [t("chart.total"), amount(data.input + data.output), estimate(data)],
            [t("chart.active"), integer(active.length) + " / " + integer(rows.length), t("chart.mean", {
              value: active.length ? amount(Math.round((data.input + data.output) / active.length)) : t("common.none"),
            })],
            [t("chart.peak"), peak ? amount(peak.tokens) : t("common.none"), peak ? dayLabel(peak.day) : ""],
            [t("chart.streak"), t("scope.days", { value: integer(current) }), t("chart.longest", { value: integer(longest) })],
          ].map(([label, value, detail]) => <View key={label} style={{ flex: 1, minWidth: wide ? 100 : "42%", gap: 3 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: small }}>{label}</Text>
            <Text style={{ ...ui.num, color: c.foreground, fontSize: base, fontWeight: "600" }}>{value}</Text>
            {detail ? <Text style={{ ...ui.num, color: c.foregroundMuted, fontSize: small }}>{detail}</Text> : null}
          </View>)}
        </View>
        <Daily wide={wide} days={rows} calendarOnly />
      </View> : null}
  </View>;
}

function Totals({ data, wide, custom }: { data: UsageStats; wide: boolean; custom?: boolean }) {
  const { c, small, title, base } = useTheme();
  const { t, integer, dayLabel, stamp, percent, amount, requests, estimate } = useInsights();
  const { input, output, cached, reasoning, daily } = data;
  const hourly = data.hourly?.map(d => ({ ...d, day: String(d.at), end:custom&&d.end ? d.end-1 : d.end }));
  const start = hourly?.[0]?.at;
  const end = hourly?.at(-1)?.end;
  const total = input + output;
  const active = daily.filter(d => d.tokens > 0);
  const peak = active.reduce<Day | undefined>((best, d) => !best || d.tokens > best.tokens ? d : best, undefined);
  const metrics = [
    [t("chart.total"), amount(total)], [t("common.requests"), requests(data)],
    [t("common.cost"), estimate(data)],
    ...(!hourly && daily.length > 1 ? [[t("chart.active"), integer(active.length) + " / " + integer(daily.length)]] : []),
  ];
  return (
    <View style={{ ...ui.panel, backgroundColor: c.surface1, borderColor: c.border, gap: 14 }}>
      <View style={{ ...ui.wrap, justifyContent: "space-between" }}>
        <Text style={{ color: c.foreground, fontSize: base, fontWeight: "600" }}>{t(hourly ? "chart.timeline" : "chart.title")}</Text>
        <Text style={{ ...ui.num, fontSize: small, color: c.foregroundMuted }}>
          {start != null && end != null ? t("chart.span", { start: stamp(start), end: stamp(end) })
            : daily.length > 1 ? t("chart.span", { start: dayLabel(daily[0].day), end: dayLabel(daily.at(-1)!.day) }) : dayLabel(daily[0].day)}
        </Text>
      </View>
      <View style={ui.wrap}>
        {metrics.map(([label, value]) => <View key={label} style={{
          flex: 1, minWidth: wide ? 110 : "44%", gap: 4, padding: 10, borderRadius: 8, backgroundColor: c.surface2,
        }}>
          <Text style={{ color: c.foregroundMuted, fontSize: small }}>{label}</Text>
          <Text style={{ ...ui.num, color: c.foreground, fontSize: title, fontWeight: "600" }}>{value}</Text>
        </View>)}
      </View>
      {data.unpricedTokens ? <Notice>
        {t(data.models.some(m => m.unpricedTokens && m.model !== "unknown") ? "chart.unpriced" : "chart.noModel", { value: amount(data.unpricedTokens) })}
      </Notice> : null}
      {data.legacyTokens ? <Notice>
        {t("chart.legacy", { value: amount(data.legacyTokens) })}
      </Notice> : null}
      <Daily days={hourly ?? daily} wide={wide} />
      {!hourly && daily.length > 1 && peak ? <Text style={{ ...ui.num, color: c.foregroundMuted, fontSize: small }}>
        {t("chart.average", { average: amount(Math.round(total / active.length)), day: dayLabel(peak.day), peak: amount(peak.tokens) })}
      </Text> : null}
      <View style={{ flexDirection: wide ? "row" : "column", gap: 16 }}>
        {([[t("common.input"), input, t("common.cached"), cached], [t("common.output"), output, t("common.reasoning"), reasoning]] as const).map(([name, count, label, part]) => (
          <View key={name} style={{ ...(wide ? ui.grow : {}), gap: 7 }}>
            <View style={{ ...ui.wrap, justifyContent: "space-between" }}>
              <Text style={{ ...ui.num, fontSize: small, color: c.foreground }}>{name} {amount(count)}</Text>
              <Text style={{ ...ui.num, fontSize: small, color: c.foregroundMuted }}>
                {label} {amount(part)}{count ? " · " + percent(100 * part / count) : ""}
              </Text>
            </View>
            <Bar value={count ? 100 * part / count : 0} color={c.statusSuccess} />
          </View>
        ))}
      </View>
    </View>
  );
}

function Breakdown({ data, select }: { data: UsageStats; select: (kind: "model" | "provider", name: string) => void }) {
  const { c, base, small } = useTheme();
  const { t, integer, amount, requests, estimate, percent, modelName } = useInsights();
  const [section, setSection] = useState<"model" | "provider">("model");
  const [sort, setSort] = useState<"tokens" | "requests" | "cost">("tokens");
  const [all, setAll] = useState(false);
  const openPricing=useContext(PricingContext);
  if (!data.models.length) return null;
  const isModel = section === "model" || !data.byProvider?.length;
  const rows = isModel ? data.models.map(m => ({ ...m, id: m.model, label: modelName(m.model) }))
    : (data.byProvider ?? []).map(p => ({ ...p, id: p.provider, label: providerName(p.provider) ?? t("common.unnamed") }));
  const metric = sort === "cost" && !data.cost ? "tokens" : sort;
  const total = metric === "cost" ? data.cost! : metric === "requests" ? Math.max(1, data.requests ?? 0) : Math.max(1, data.input + data.output);
  rows.sort((a,b) => (b[metric] ?? -1) - (a[metric] ?? -1));
  return (
    <View style={{ ...ui.panel, backgroundColor: c.surface1, borderColor: c.border, gap: 4 }}>
      <View style={{ ...ui.wrap, justifyContent: "space-between", paddingBottom: 6 }}>
        <Text style={{ fontSize: base, color: c.foreground, fontWeight: "600" }}>{t("pricing.title")}</Text>
        <Segments choices={[["model", t("common.model")], ["provider", t("common.provider")]]} selected={section}
          select={next => { setSection(next); setAll(false); }} />
      </View>
      {data.cost != null ? <Text style={{ fontSize: small, color: c.foregroundMuted }}>{t("pricing.reference")}</Text> : null}
      {rows.length > 1 ? <View style={ui.wrap}>
        <Text style={{ fontSize: small, color: c.foregroundMuted }}>{t("chart.share")}</Text>
        <Segments choices={[["tokens", t("chart.metricTokens")], ["requests", t("common.requests")], ["cost", t("common.cost")]]}
          selected={metric} select={setSort} />
      </View> : null}
      {(all ? rows : rows.slice(0, 5)).map(m => {
        const share = 100 * (m[metric] ?? 0) / total;
        const custom = isModel && m.id && Object.hasOwn(data.prices ?? {}, pricingKey(m.id));
        return (
          <View key={m.id ?? "missing-provider"} style={{ paddingVertical: 6, gap: 8 }}>
            <View style={ui.row}>
              <Pressable disabled={!m.id} accessibilityRole="button" accessibilityLabel={t("scope.filter", { name: m.label })}
                onPress={() => m.id && select(section, m.id)}
                style={({ pressed }) => ({ ...ui.grow, gap: 5, opacity: pressed ? 0.55 : 1 })}>
                <View style={ui.row}>
                  <Text numberOfLines={2} style={{ flexShrink: 1, fontSize: base, color: c.foreground }}>{m.label}</Text>
                  {m.id ? <Icon name="ListFilter" size={12} color={c.foregroundMuted} /> : null}
                </View>
                <Text style={{ ...ui.num, fontSize: small, color: c.foregroundMuted }}>
                  {t("common.tokens", { value: amount(m.tokens) })} · {m[metric] != null ? percent(share) : t("common.none")} · {requests(m)}
                </Text>
              </Pressable>
              <View style={{ gap: 3, alignItems: "flex-end" }}>
                <Text style={{ ...ui.num, fontSize: small, color: c.foreground }}>{estimate(m)}</Text>
                {isModel && m.id && m.id !== "unknown" ?
                  <Button compact label={t(custom ? "pricing.edit" : standardPrice(m.id) ? "pricing.standard" : "pricing.set")}
                    accessibilityLabel={t("pricing.name", { name: m.label })} onPress={() => openPricing(m.id)} /> : null}
              </View>
            </View>
            <Bar value={share} color={c.statusSuccess} />
          </View>
        );
      })}
      {rows.length > 5 ? <Button compact label={all ? t("common.collapse") : t("common.showAll", { value: integer(rows.length) })} onPress={() => setAll(!all)} /> : null}
    </View>
  );
}

function Timing({ sample }: { sample: Sample }) {
  const { t, locale, integer } = useInsights();
  const { c, small } = useTheme();
  const parts = [
    sample.compacted && t("audit.compaction"),
    sample.success === false && t("audit.failedRequest"),
    sample.retries ? t("audit.retries", { value: integer(sample.retries) }) : null,
    sample.ttft != null ? t("health.ttft", { value: integer(sample.ttft) }) :
      sample.turnTtft != null ? t("health.turnTtft", { value: integer(sample.turnTtft) }) : null,
    sample.generationMs ? t("audit.duration", { value: integer(sample.generationMs) }) : null,
    sample.speed ? t(sample.visibleOnly ? "health.visibleSpeed" : "health.speed", { value: sample.speed.toLocaleString(locale, { maximumFractionDigits: 1 }) }) : null,
  ].filter(Boolean);
  return parts.length ? <Text style={{ ...ui.num, fontSize: small, color: c.foreground }}>{parts.join(" · ")}</Text> : null;
}

function Audit({ host, threadId, filters, prices }: { host: string; threadId: string; filters: Filters; prices?: Record<string, Price> }) {
  const { c, small, base } = useTheme();
  const { t, locale, stamp, integer, percent, usd, modelName } = useInsights();
  const [expanded, setExpanded] = useState<string>();
  const read = useRpc(auditRpc);
  const [requestedPage,setPage]=useState(0)
  const requestedOffset = Math.floor(requestedPage/4)*20
  const { data:result, isError, refetch } = useQuery({
    queryKey: ["codex-console", host, "audit", threadId, filters, requestedOffset],
    queryFn: () => read({ ...filters, threadId, offset:requestedOffset }),
    staleTime: 10_000, refetchInterval: requestedPage === 0 ? 15_000 : false, retry: 1,
    enabled:useContext(PageVisible),
  });
  const {data,params:{page,offset},retained}=useLastResult(host+':'+threadId,result,{page:requestedPage,offset:requestedOffset})
  const details=useTelemetry(host,{...filters,threadId,offset})
  if (isError && !data) return <View style={ui.row}>
    <Text style={{ ...ui.grow, color: c.foregroundMuted, fontSize: small }}>{t("audit.failed")}</Text>
    <Button compact label={t("common.retry")} onPress={() => void refetch()} />
  </View>;
  if (!data) return <Pending />;
  if (!data.total) return null;
  const start = page * 5;
  return (
    <View style={{ backgroundColor: c.surface2, padding: 12, gap: 10, borderRadius: 9 }}>
      <View style={{ ...ui.wrap, justifyContent: "space-between" }}>
        <Text style={{ ...ui.num, color: c.foreground, fontWeight: "600", fontSize: base }}>
          {t("audit.title", { first: integer(start + 1), last: integer(Math.min(start + 5, data.total)), total: integer(data.total) })}
        </Text>
        {data.total > 5 ? <View style={ui.row}>
          {isError?<Button compact label={t('common.retry')} onPress={()=>void refetch()}/>:null}
          <Button compact label={t("audit.prev")} busy={retained&&!isError&&requestedPage<page} disabled={!page} onPress={() => setPage(page - 1)} />
          <Button compact label={t("audit.next")} busy={retained&&!isError&&requestedPage>page} disabled={start + 5 >= data.total} onPress={() => setPage(page + 1)} />
        </View> : null}
      </View>
      {data.items.slice(start - offset, start - offset + 5).map((r, index) => {
        const previous = data.items[start - offset + index + 1];
        const hit = r.input ? r.cached / r.input : 0;
        const exactPair = previous && !previous.estimated && !r.estimated;
        const change = exactPair && previous.model !== r.model;
        const drop = exactPair && r.at - previous.at <= 300_000 && previous.input && previous.cached / previous.input >= 0.7
          && r.input >= 10_000 && hit < 0.5;
        const key = r.at + ":" + (start + index);
        const open = expanded === key;
        const price = effectivePrice(r, prices ?? {});
        const baseRate = priceFor(r.model, prices ?? {});
        const long = price && baseRate && price.input !== baseRate.input;
        const timing = details.data?.audit[start - offset + index];
        const linked = timing && timing.at === r.at && timing.model === r.model && timing.provider === r.provider
          && timing.input === r.input && timing.output === r.output && timing.cached === r.cached;
        const number = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 12 });
        return (
          <Pressable key={key} accessibilityRole="button" accessibilityState={{ expanded: open }}
            onPress={() => setExpanded(open ? undefined : key)} style={{ borderTopWidth: 1, borderColor: c.border, gap: 4, paddingTop: 9 }}>
            <View style={ui.row}>
              <Text style={{ ...ui.grow, fontSize: small, color: c.foreground, fontWeight: "600" }}>
                {[stamp(r.at), providerName(r.provider), modelName(r.model)].filter(Boolean).join(" · ")}
              </Text>
              <Text style={{ ...ui.num, fontSize: small, color: c.foreground }}>{r.cost == null ? t("common.unpriced") : usd(r.cost)}</Text>
              <Icon name={open ? "ChevronUp" : "ChevronDown"} color={c.foregroundMuted} size={13} />
            </View>
            {open ? <>
            {linked ? <Timing sample={timing} /> : null}
            <Text selectable style={{ ...ui.num, color: c.foregroundMuted, fontSize: small }}>
              {t("audit.parts", { cold: integer(r.input - r.cached), cached: integer(r.cached), hit: percent(100 * hit), output: integer(r.output) })}
              {r.reasoning ? " · " + t("audit.reason", { value: integer(r.reasoning) }) : ""}
            </Text>
            {price && r.cost != null ? <Text selectable style={{ ...ui.num, fontSize: small, color: c.foregroundMuted }}>
              {long ? t("pricing.long") + " · " : ""}
              {t("audit.formula", { cold: integer(r.input - r.cached), inputPrice: number(price.input), cached: integer(r.cached),
                cachedPrice: number(price.cached), output: integer(r.output), outputPrice: number(price.output), factor: integer(1_000_000) })}
            </Text> : null}
            {previous ? <Text style={{ fontSize: small, color: c.foregroundMuted }}>
              {t("audit.gap", { seconds: number((r.at - previous.at) / 1000) })}
            </Text> : null}
            </> : <Text style={{ fontSize: small, color: c.foregroundMuted }}>{t("common.tokens", { value: integer(r.input + r.output) })}</Text>}
            {r.estimated || change || drop ? <Text style={{ color: drop ? c.statusWarning : c.foregroundMuted, fontSize: small }}>
              {[r.estimated && t("audit.delta"), change && t("audit.changed"), drop && t("audit.drop")].filter(Boolean).join(" · ")}
            </Text> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

function Session({ record, focus, host, filters, prices, jump }: {
  jump?:{thread?:string}
  record: SessionStat; focus?: string; host: string; filters: Filters; prices?: Record<string, Price>;
}) {
  const active = record.threadId === focus;
  const [open, setOpen] = useState(active);
  useLayoutEffect(()=>{if(active&&jump?.thread===focus)setOpen(true)},[active,focus,jump])
  const { c, small, base } = useTheme();
  const { t, locale, integer, stamp, tokens, amount, requests, estimate, modelName } = useInsights();
  const { files, tokensPerSecond, parentId, contextUsed, contextSize } = record;
  const label = t(parentId ? "session.child" : active ? "session.current" : "session.normal");
  return (
    <View style={{ borderTopWidth: 1, borderColor: c.border }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}
        style={{ ...ui.row, paddingVertical: 12 }}>
        <Icon name={parentId ? "GitBranch" : "MessageSquare"} color={active ? c.accent : c.foregroundMuted} size={15} />
        <View style={{ ...ui.grow, gap: 4 }}>
          <Text numberOfLines={2} style={{ color: c.foreground, fontSize: base }}>
            {[providerName(record.provider), modelName(record.model), label + " " + record.threadId.slice(-6)].filter(Boolean).join(" · ")}
          </Text>
          <Text style={{ ...ui.num, fontSize: small, color: c.foregroundMuted }}>
            {[stamp(record.updatedAt), requests(record), files.length && t("session.files", { count: files.length, value: integer(files.length) }),
              tokensPerSecond && t("session.speed", { value: tokensPerSecond.toLocaleString(locale) })].filter(Boolean).join(" · ")}
          </Text>
        </View>
        <View style={{ alignItems: "flex-end", gap: 3 }}>
          <Text style={{ ...ui.num, fontSize: base, color: c.foreground }}>{amount(record.input + record.output)}</Text>
          <Text style={{ ...ui.num, fontSize: small, color: c.foregroundMuted }}>{estimate(record)}</Text>
        </View>
        <Icon name={open ? "ChevronUp" : "ChevronDown"} color={c.foregroundMuted} size={14} />
      </Pressable>
      {open ? <View style={{ gap: 7, paddingBottom: 14 }}>
        <Text style={{ ...ui.num, fontSize: small, color: c.foreground }}>
          {t("session.counts", { input: integer(record.input), cached: integer(record.cached), output: integer(record.output), reasoning: integer(record.reasoning) })}
        </Text>
        {contextUsed != null ? <Text style={{ fontSize: small, color: c.foregroundMuted }}>
          {t("session.context", { value: tokens(contextUsed) + (contextSize ? " / " + tokens(contextSize) : "") })}
        </Text> : null}
        <Text selectable style={{ fontSize: small, color: c.foregroundMuted }}>{record.threadId}{parentId ? " · " + t("session.parent", { id: parentId.slice(-6) }) : ""}</Text>
        {record.unpricedTokens ? <Text style={{ fontSize: small, color: c.foregroundMuted }}>
          {t("session.unpriced", { value: integer(record.unpricedTokens) })}
        </Text> : null}
        <Audit key={JSON.stringify(filters)} host={host} threadId={record.threadId} filters={filters} prices={prices} />
        {files.map(file => <View style={ui.row} key={file}>
          <Icon name="FilePenLine" size={14} color={c.foregroundMuted} />
          <Text selectable style={{ ...ui.grow, color: c.foreground, fontSize: small }}>{file}</Text>
        </View>)}
      </View> : null}
    </View>
  );
}

function Weekly({ host, data, totals, select, showUnknown, calendar }: {
  host: string; data?: Dashboard; totals: NonNullable<UsageStats["weekly"]>;
  select: (id: string) => void; showUnknown: () => void; calendar: () => void;
}) {
  const { c, base, title, small } = useTheme();
  const { t, stamp, integer, usd, amount, percent } = useInsights();
  const hidden = new Set(hiddenAccountIds(data))
  const windows = totals.windows.filter(period=>!hidden.has(period.accountId))
  const candidates = windows.flatMap(period => {
    const account = data?.accounts.find(a => a.id === period.accountId && a.weekly?.resetAt === period.resetAt);
    return account ? [{ account, ...period }] : [];
  });
  const account = windows.length === 1 ? candidates[0]?.account : undefined;
  const week = account?.weekly;
  const [open, setOpen] = useState(!!week?.calibration);
  const priced = candidates.filter(row => row.account.weekly?.dollarsLeft != null);
  const measured = candidates.filter(row => row.account.weekly?.remaining != null);
  const unassigned = totals.unassignedTokens > 0 ? <View style={ui.wrap}>
    <Button compact label={t("weekly.inspect")} onPress={showUnknown} />
  </View> : null;
  if (!windows.length) return <View style={ui.wrap}>
    <Button compact label={t("weekly.calendar")} onPress={calendar} />
    {unassigned}
  </View>;
  if (!week || !account) return <View style={{ ...ui.panel, backgroundColor: c.surface1, borderColor: c.border }}>
    <View style={{ ...ui.wrap, justifyContent: "space-between" }}>
      <Text style={{ color: c.foreground, fontSize: base, fontWeight: "600" }}>
        {t("weekly.accounts", { value: integer(windows.length) })}
      </Text>
      <Button compact icon={open ? "ChevronUp" : "ChevronDown"} label={t("weekly.periods")} onPress={() => setOpen(!open)} />
    </View>
    {measured.length ? <View style={{ gap: 4 }}>
      <Text style={{ ...ui.num, color: c.foreground, fontSize: title, fontWeight: "600" }}>
        {t("weekly.tokensLeft", { value: amount(measured.reduce((v, row) => v + row.account.weekly!.remaining!, 0)) })}
      </Text>
      <Text style={{ ...ui.num, color: c.foregroundMuted, fontSize: small }}>
        {t("weekly.measured", { n: integer(measured.length) })}
        {priced.length ? " · " + t("weekly.priced", {
          n: integer(priced.length), value: usd(priced.reduce((v, row) => v + row.account.weekly!.dollarsLeft!, 0)),
        }) : ""}
      </Text>
    </View> : null}
    {open ? windows.map(period => {
      const item = candidates.find(row => row.accountId === period.accountId)?.account;
      return <Pressable key={period.accountId} disabled={!item} accessibilityRole="button"
        onPress={() => select(period.accountId)} style={{ ...ui.row, borderTopColor: c.border, borderTopWidth: 1, paddingTop: 10 }}>
        <View style={{ ...ui.grow, gap: 4 }}>
          <Text style={{ color: c.foreground, fontSize: base }}>
            {item ? accountName(item, data!.accounts) : t("scope.unavailable")}
          </Text>
          <Text style={{ ...ui.num, color: c.foregroundMuted, fontSize: small }}>
            {t("chart.span", { start: stamp(period.start), end: stamp(period.resetAt) })}
          </Text>
        </View>
        {item?.weekly ? <Text style={{ ...ui.num, fontSize: small, color: c.foreground }}>
          {t("weekly.left", { value: percent(100 - item.weekly.used) })}
        </Text> : null}
        <Icon name="ChevronRight" size={14} color={c.foregroundMuted} />
      </Pressable>;
    }) : null}
    {unassigned}
  </View>;
  const left = Math.max(0, Math.min(100, 100 - week.used));
  return <View style={{ ...ui.panel, gap: 10, backgroundColor: c.surface1, borderColor: c.border }}>
    <View style={{ ...ui.wrap, justifyContent: "space-between" }}>
      <Text style={{ color: c.foreground, fontSize: base, fontWeight: "600" }}>{t(week.capacity != null ? "weekly.estimate" : "weekly.title")}</Text>
      <Text selectable style={{ color: c.foregroundMuted, fontSize: small }}>{accountName(account, data!.accounts)}</Text>
    </View>
    <View style={{ ...ui.wrap, justifyContent: "space-between" }}>
      <Text style={{ ...ui.num, fontSize: base, color: c.foreground }}>{t("weekly.left", { value: percent(left) })}</Text>
      <Text style={{ ...ui.num, fontSize: small, color: c.foregroundMuted }}>
        {t("chart.span", { start: stamp(candidates[0].start), end: stamp(week.resetAt) })}
      </Text>
    </View>
    <Bar color={left <= 10 ? c.statusWarning : c.statusSuccess} value={left} />
    {week.capacity != null && week.remaining != null ? <View style={ui.wrap}>
      {([[t("weekly.estimated"), week.remaining, week.dollarsLeft], [t("weekly.total"), week.capacity, week.dollars]] as const)
        .map(([label, value, cost]) => <View key={label} style={{ minWidth: 120, flex: 1, gap: 4 }}>
          <Text style={{ fontSize: small, color: c.foregroundMuted }}>{label}</Text>
          <Text style={{ ...ui.num, fontSize: title, color: c.foreground, fontWeight: "600" }}>
            {amount(value)}
            {cost != null ? <Text style={{ fontSize: small, color: c.foregroundMuted }}> · {usd(cost)}</Text> : null}
          </Text>
        </View>)}
    </View> : null}
    <ResetNote account={account} hint={data?.resetHint} now={Date.now()} weekly />
    <WeeklyTrend key={account.id + week.resetAt} week={week} />
    <PricingCoverage week={week} />
    <View style={ui.wrap}>
      <Button compact label={t("weekly.sampling")} icon={open ? "ChevronUp" : "ChevronDown"}
        selected={open} onPress={() => setOpen(!open)} />
    </View>
    {open ? <SampleControls key={account.id + week.resetAt} host={host} id={account.id} week={week} /> : null}
    {unassigned}
  </View>;
}

function Health({ data, host, filters }: { data: UsageStats; host: string; filters: Filters }) {
  const { t, modelName, requests, integer, percent, locale } = useInsights();
  const { c, small, base } = useTheme();
  const [open, setOpen] = useState(false);
  const telemetry = useTelemetry(host, filters, open);
  const models = data.models.filter(m => m.model !== "unknown" && m.tokens > 0);
  const extra = telemetry.data?.models.filter(item => item.model !== "unknown" && item.turns &&
    !models.some(m => m.model === item.model)) ?? [];
  if (!models.length) return null;
  return <View style={{ ...ui.panel, backgroundColor: c.surface1, borderColor: c.border }}>
    <Pressable style={ui.row} accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}>
      <Icon name="Activity" size={16} color={c.foregroundMuted} />
      <Text style={{ ...ui.grow, color: c.foreground, fontWeight: "600", fontSize: base }}>{t("health.title")}</Text>
      <Icon name={open ? "ChevronUp" : "ChevronDown"} size={15} color={c.foregroundMuted} />
    </Pressable>
    {open && telemetry.isPending ? <Pending /> : null}
    {open && telemetry.isError ? <Button compact label={t("common.retry")} onPress={() => void telemetry.refetch()} /> : null}
    {open && telemetry.data?.compactions ? <Text style={{ fontSize: small, color: c.foregroundMuted }}>
      {t("health.compactions", { value: integer(telemetry.data.compactions) })}
    </Text> : null}
    {open ? [...models, ...extra.map(item => ({ model: item.model, tokens: 0 } as UsageStats["models"][number]))].map(m => {
      const evidence = telemetry.data?.models.find(item => item.model === m.model);
      const state = evidence && evidence.traced >= 20 ?
        evidence.errors / evidence.traced > 0.05 ? "health.errors" :
          evidence.retrySamples >= 20 && evidence.retries / evidence.retrySamples > 0.1 ? "health.manyRetries" :
            evidence.retrySamples >= 20 ? "health.healthy" : null : null;
      const values = evidence ? [
        evidence.turns ? t("health.turns", { n: integer(evidence.turns), success: integer(evidence.turns - evidence.failed) }) : null,
        evidence.traced ? t("health.traced", { n: integer(evidence.traced), success: integer(evidence.traced - evidence.errors) }) : null,
        evidence.retrySamples ? t("health.retries", { n: integer(evidence.retrySamples), retries: integer(evidence.retries) }) : null,
        evidence.firstToken != null ? t("health.ttft", { value: integer(Math.round(evidence.firstToken)) }) :
          evidence.turnFirstToken != null ? t("health.turnTtft", { value: integer(Math.round(evidence.turnFirstToken)) }) : null,
        evidence.speed != null ? t("health.speed", { value: evidence.speed.toLocaleString(locale, { maximumFractionDigits: 1 }) }) : null,
        evidence.compactions ? t("health.compactions", { value: integer(evidence.compactions) }) : null,
      ].filter(Boolean) : [];
      return <View key={m.model} style={{ gap: 5 }}>
      <View style={ui.row}>
        <Text style={{ ...ui.grow, fontSize: base, color: c.foreground }}>{modelName(m.model)}</Text>
        {state ? <Text style={{ fontSize: small, color: state === "health.healthy" ? c.statusSuccess : c.statusWarning }}>{t(state)}</Text> : null}
        <Text style={{ ...ui.num, fontSize: small, color: c.foregroundMuted }}>{requests(m)}</Text>
      </View>
      {values.length ? <Text style={{ ...ui.num, fontSize: small,
        color: evidence?.failed || evidence?.errors ? c.statusWarning : c.foreground }}>{values.join(" · ")}</Text> : null}
      <Text style={{ ...ui.num, fontSize: small, color: c.foregroundMuted }}>
        {[
          m.input && m.cached != null ? t("health.cache", { rate: percent(m.cached * 100 / m.input) }) : null,
          m.legacyTokens ? t("health.coverage", { rate: percent((m.tokens - m.legacyTokens) * 100 / m.tokens) }) : null,
          m.requests && !m.legacyTokens && m.output != null ?
            t("health.output", { value: integer(Math.round(m.output / m.requests)) }) : null,
        ].filter(Boolean).join(" · ")}
      </Text>
      {m.input && m.cached != null ? <Bar value={m.cached * 100 / m.input} color={c.accent} /> : null}
    </View>;
    }) : null}
  </View>;
}

function AccountStrip({dashboard,selected,pending,choose,width}:{
  dashboard?:Dashboard;selected?:string;pending?:string;choose:(id?:string)=>void;width:number
}) {
  const {c,base,small,tiny}=useTheme()
  const {t,planName}=useInsights()
  const accounts=dashboard?.accounts??[]
  const options=[
    {id:'all',label:t('scope.accounts'),icon:'Users',plan:undefined},
    ...accounts.map(account=>({
      id:account.id,label:accountName(account,accounts),icon:'UserRound',plan:planName(account.plan),
    })),
    {id:'unknown',label:t('scope.unknown'),icon:'CircleHelp',plan:undefined},
  ]
  return <ScrollView horizontal showsHorizontalScrollIndicator={width<620||accounts.length>3}
    style={{flexGrow:0,flexShrink:0}} contentContainerStyle={{gap:7,alignItems:'stretch',paddingBottom:4}}>
    {options.map(item=>{
      const active=item.id===(selected??'all')
      const busy=pending===item.id
      return <Pressable key={item.id} accessibilityRole="radio" accessibilityLabel={item.label}
        accessibilityState={{selected:active,busy}} onPress={()=>choose(item.id==='all'?undefined:item.id)}
        style={({pressed})=>({...ui.row,gap:7,paddingHorizontal:12,minHeight:46,borderRadius:10,
          maxWidth:width<600?200:280,borderWidth:1,borderColor:active?c.accent:c.border,
          backgroundColor:active?c.surface2:pressed?c.surface2:c.surface1})}>
        {busy?<ActivityIndicator color={c.accent} size="small"/>:<Icon name={active?'CheckCircle2':item.icon} color={active?c.accent:c.foregroundMuted} size={16}/>}
        <View style={{flexShrink:1,gap:1}}>
          <Text numberOfLines={1} ellipsizeMode="middle" style={{fontSize:item.plan?small:base,fontWeight:active?'600':'500',color:c.foreground}}>{item.label}</Text>
          {item.plan?<Text numberOfLines={1} style={{fontSize:tiny,color:c.foregroundMuted}}>{item.plan}</Text>:null}
        </View>
      </Pressable>
    })}
  </ScrollView>
}

export function Stats({ host, thread: initialThread, width,jump }: {
  host: string; thread?: string; width: number; jump?:{account?:string;thread?:string}
}) {
  const { t, integer, modelName, locale } = useInsights()
  const thread=jump ? jump.thread : initialThread
  const scroll=useRef<import('react-native').ScrollView>(null)
  const [preferredRange,setPreferredRange]=useState<number|'weekly'|UsageRange>(thread?30:'weekly')
  const [editingRange,editRange]=useState(false)
  const setRange=(value:number|'weekly'|UsageRange)=>{
    setPreferredRange(value)
    editRange(false)
  }
  const [scope,setScope]=useState<'all'|'main'|'subagent'>('all')
  const [selectedAccount,setAccountId]=useState<string|undefined>(jump?.account)
  const {data:dashboard,refetch:refreshAccounts}=useDashboard(host,undefined,60000,true)
  const hiddenIds=hiddenAccountIds(dashboard)
  const visibility=JSON.stringify([...hiddenIds].sort())
  const accountId=selectedAccount && hiddenIds.includes(selectedAccount)?undefined:selectedAccount
  const [provider,setProvider]=useState<string>()
  const [model,setModel]=useState<string>()
  const [menu,setMenu]=useState<'provider'|'model'>()
  const [sort,setSort]=useState<'recent'|'tokens'|'cost'>('recent')
  useLayoutEffect(()=>{
    if(jump?.account||thread){
      setAccountId(jump?.account)
      setRange(thread?30:'weekly')
      setModel(undefined)
      setProvider(undefined)
      setScope('all')
      if(thread){
        setMenu(undefined)
        setSort('recent')
        scroll.current?.scrollTo({y:0,animated:false})
      }
    }
  },[jump,thread])
  useLayoutEffect(()=>{
    if (selectedAccount && !accountId) {
      setAccountId(undefined)
      setProvider(undefined)
      setModel(undefined)
      setMenu(undefined)
    }
  },[selectedAccount,accountId])
  const choose=setAccountId
  const range=accountId==='unknown'&&preferredRange==='weekly'?7:preferredRange
  const filters: Filters = {
    days:typeof range==='number'?range:range==='weekly'?7:365,
    range:typeof range==='object'?range:undefined,weekly:range==='weekly',provider,model,accountId,
    scope:scope==='all'?undefined:scope,
  }
  const accounts=dashboard?.accounts??[]
  const request=useStats(host,thread,true,{...filters,sort})
  const frame=useLastResult(JSON.stringify([host,thread,visibility]),request.data,{filters,sort,range,scope,thread})
  const {data,retained}=frame
  const displayed=frame.params.filters
  const {c,base}=useTheme()
  const providers=data?.providers??[]
  const models=data?.availableModels??data?.models.map(m=>m.model)??[]
  const sessions=data?.sessions??[]
  const bill=sessions.find(s=>s.threadId===frame.params.thread)
  const current=accounts.find(a=>a.id===displayed.accountId)
  const label=current?accountName(current,accounts):t(displayed.accountId==='unknown'?'scope.unknown':'scope.unavailable')
  const pickProvider=menu==='provider'
  const selected=pickProvider?provider:model
  const options=pickProvider?providers:models
  const pick=pickProvider?setProvider:setModel
  const clear=()=>{
    setModel(undefined)
    setProvider(undefined)
    setScope('all')
    setMenu(undefined)
  }
  const busy=retained&&request.isFetching
  const refreshing=useDelayedBusy(request.isFetching)
  const rangeLabel=(time:number)=>new Date(time).toLocaleString(locale,{year:'numeric',month:'short',day:'numeric',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
  const ranges:[number|'weekly'|'custom',string][]=[
    [1,t('scope.today')],[0,t('scope.hours')],[7,t('scope.days',{value:integer(7)})],
    [30,t('scope.days',{value:integer(30)})],[365,t('scope.year')],['custom',t('scope.custom')],
  ]
  if(displayed.accountId!=='unknown')ranges.unshift(['weekly',t('scope.weekly')])
  return <View style={{...ui.grow,gap:8}}>
    <AccountStrip dashboard={dashboard} selected={displayed.accountId} width={width} choose={choose}
      pending={busy&&displayed.accountId!==accountId?accountId??'all':undefined}/>
    <ScrollView ref={scroll} style={ui.grow} keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingBottom:28}}>
      {bill?<Session key={visibility+bill.threadId} record={bill} focus={bill.threadId} host={host}
        filters={displayed} prices={data?.prices} jump={jump}/>:null}
      <View style={{gap:14,paddingBottom:12}}>
        <View style={{...ui.wrap,justifyContent:'space-between'}}>
          <Text numberOfLines={1} ellipsizeMode="middle"
            style={{color:c.foreground,fontSize:base,fontWeight:'600',flexBasis:170,flexGrow:1,flexShrink:1}}>
            {displayed.accountId?t('scope.accountUsage',{name:label}):t('scope.title')}
          </Text>
          <View style={ui.wrap}>
            <PriceLink compact={width<480}/>
            <Button icon="RefreshCw" busy={refreshing} disabled={request.isFetching} compact={width<480} label={t('common.refresh')}
              onPress={()=>{void refreshAccounts();void request.refetch()}}/>
          </View>
        </View>
        <View style={{gap:9}}>
          <Segments<number|'weekly'|'custom'> choices={ranges}
            pending={busy&&frame.params.range!==range?(typeof range==='object'?'custom':range):undefined}
            selected={editingRange||typeof frame.params.range==='object'?'custom':frame.params.range}
            select={id=>{setMenu(undefined);if(id==='custom')editRange(!editingRange);else setRange(id)}}/>
          {editingRange?<RangePicker value={filters.range} cancel={()=>editRange(false)} apply={setRange}/>
            :displayed.range?<Button icon="CalendarDays" label={t('chart.span',{
              start:rangeLabel(displayed.range.from),end:rangeLabel(displayed.range.to-1),
            })} onPress={()=>editRange(true)}/>:null}
          <View style={ui.wrap}>
            <Segments choices={[['all',t('scope.all')],['main',t('scope.main')],['subagent',t('scope.children')]]}
              selected={frame.params.scope} pending={busy&&frame.params.scope!==scope?scope:undefined} select={setScope}/>
            {providers.length||provider?<Button compact label={providerName(provider)??t('scope.providers')} icon={pickProvider?'ChevronUp':'ChevronDown'}
              selected={!!provider||pickProvider} accessibilityLabel={t('scope.filter',{name:providerName(provider)??t('scope.providers')})}
              onPress={()=>setMenu(pickProvider?undefined:'provider')}/>:null}
            {models.length||model?<Button compact label={model?modelName(model):t('scope.models')} icon={menu==='model'?'ChevronUp':'ChevronDown'}
              selected={!!model||menu==='model'} accessibilityLabel={t('scope.filter',{name:model?modelName(model):t('scope.models')})}
              onPress={()=>setMenu(menu==='model'?undefined:'model')}/>:null}
            {provider||model||scope!=='all'?<Button compact icon="X" label={t('scope.clear')} onPress={clear}/>:null}
          </View>
          {menu?<View style={{...ui.wrap,...ui.panel,gap:6,padding:10,backgroundColor:c.surface1,borderColor:c.border}}>
            <Button compact label={t(pickProvider?'scope.providers':'scope.models')} selected={!selected} onPress={()=>pick(undefined)}/>
            {options.map(id=><Button key={id} compact label={pickProvider?providerName(id)??id:modelName(id)}
              selected={id===selected} onPress={()=>pick(id)}/>)}
          </View>:null}
          {displayed.accountId==='unknown'?<Notice>{t('scope.unknownHint')}</Notice>:null}
        </View>
        {request.isError?<Notice warning>{t('scope.failed')}</Notice>:null}
        {data?.weekly && displayed.weekly?<Weekly key={displayed.accountId ?? "all"} host={host} data={dashboard} totals={data.weekly}
          select={choose} showUnknown={()=>choose('unknown')} calendar={()=>setRange(7)}/>:null}
        {data&&sessions.length?<Totals data={data} wide={width>=700} custom={!!displayed.range}/>:null}
        {!displayed.range?<Activity key={visibility} host={host} filters={displayed} wide={width>=700}/>:null}
        {data&&!sessions.length&&(!data.weekly||data.weekly.windows.length>0)?<Notice>{displayed.range||displayed.accountId||displayed.model||displayed.provider||displayed.scope
          ?t('scope.filteredEmpty'):t((displayed.days??0)<365?'scope.empty':'scope.emptyYear')}</Notice>:null}
        {data&&sessions.length?<>
          <Breakdown data={data} select={(kind,id)=>{if(kind==='model')setModel(id);else setProvider(id)}}/>
          <Health data={data} host={host} filters={displayed}/>
          <View style={{...ui.wrap,justifyContent:'space-between'}}>
            <Text style={{color:c.foreground,fontSize:base,fontWeight:'600'}}>{t('session.title',{
              value:data.sessionCount&&data.sessionCount>sessions.length
                ? integer(sessions.length)+' / '+integer(data.sessionCount):integer(sessions.length),
            })}</Text>
            {sessions.length>1?<View style={ui.wrap}>
              {busy&&sort!==frame.params.sort?<ActivityIndicator size="small" color={c.accent}/>:null}
              <Segments choices={[['recent',t('session.recent')],['tokens',t('session.usage')],['cost',t('session.cost')]]}
                selected={frame.params.sort} select={setSort}/>
            </View>:null}
          </View>
        </>:null}
      </View>
      {sessions.filter(item=>item!==bill).map(item=><Session key={visibility+item.threadId} record={item} focus={frame.params.thread} host={host}
        filters={displayed} prices={data?.prices}/>)}
    </ScrollView>
  </View>
}
