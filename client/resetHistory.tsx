import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { sites, type ResetEvent, type ResetPart, type Source } from "../shared/resets.ts";
import en from "./locales/resetHistory/en.json";
import zhCN from "./locales/resetHistory/zh-CN.json";
import { ResetCalendar } from "./resetCalendar.tsx";
import { SourceLink } from "./resetNote.tsx";
import { Button, ui, useTheme } from "./ui.tsx";

const labels = defineTranslations({ resources: { en, "zh-CN": zhCN } });
const groups = ["all", "regular", "banked", "alerts", "updates", "milestone"] as const;
type Group = typeof groups[number];
type Service = NonNullable<ResetPart["service"]>;

function matches(event: ResetEvent, filter: Group) {
  if (filter === "alerts") return event.kind === "watch" || event.kind === "scheduled" ||
    (event.kind === "banked" && !event.confirmed && event.grant !== "update");
  if (filter === "updates") return event.kind === "post" || event.kind === "credit" ||
    event.grant === "update" || event.reasons?.includes("compensation");
  return filter === "all" || event.kind === filter;
}

// 一条原帖可以同时确认这次重置并预告下次重置。
function posts(events: ResetEvent[]) {
  const rows = new Map<string, ResetEvent[]>();
  for (const event of events) {
    const key = event.url ? [event.url, event.at, event.text].join("\n") : event.id;
    const row = rows.get(key);
    if (row) row.push(event);
    else rows.set(key, [event]);
  }
  return [...rows.values()];
}

function useHistory() {
  const { t, locale } = useTranslation(labels);
  const { c, base, small, tiny } = useTheme();
  const time = new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const caption = { ...ui.num, fontSize: tiny, color: c.foregroundMuted };
  const heading = { fontSize: base, color: c.foreground, fontWeight: "600" as const };
  const panel = { ...ui.panel, backgroundColor: c.surface1, borderColor: c.border };
  const item = { borderTopWidth: 1, borderColor: c.border, paddingTop: 10, gap: 5 };
  return { t, locale, time, caption, heading, panel, item, c, small, base };
}

function StatusHistory({ service }: { service: Service }) {
  const { t, time, caption, heading, panel, item, c, small } = useHistory();
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(4);
  const [details, setDetails] = useState<string>();
  const [filter, setFilter] = useState<string>();
  function surface(id: string) {
    return Object.prototype.hasOwnProperty.call(en.surfaces, id) ? t(`surfaces.${id as keyof typeof en.surfaces}`) : id;
  }
  function stage(state?: string) {
    if (state && Object.prototype.hasOwnProperty.call(en.stage, state)) return t(`stage.${state as keyof typeof en.stage}`);
  }
  const incidents = filter ? service.incidents.filter(i => i.surfaces?.includes(filter)) : service.incidents;
  function badge(state: string) {
    const key = Object.prototype.hasOwnProperty.call(en.statuses, state) ? state as keyof typeof en.statuses : "unknown";
    const color = key === "operational" ? c.statusSuccess : key === "unknown" ? c.foregroundMuted : c.statusWarning;
    return <Text style={{ fontSize: small, color }}>{t(`statuses.${key}`)}</Text>;
  }
  return <View style={panel}>
    <Pressable accessibilityRole="button" accessibilityLabel={t("service")} accessibilityState={{ expanded }}
      onPress={() => setExpanded(!expanded)} style={{ ...ui.row, minHeight: 28 }}>
      <Text style={{ ...heading, ...ui.grow }}>{t("service")}</Text>
      {badge(service.status)}
      <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={16} color={c.foregroundMuted} />
    </Pressable>
    {expanded ? <>
      <View style={{ ...ui.wrap, columnGap: 14 }}>
        <Text style={caption}>{t("checked", { time: time.format(service.checkedAt) })}</Text>
        <Text style={caption}>{t("count", { n: service.count })}</Text>
        {service.open != null ? <Text style={caption}>{t("open", { n: service.open })}</Text> : null}
        {service.resolved != null ? <Text style={caption}>{t("resolvedCount", { n: service.resolved })}</Text> : null}
        {service.compensated != null ? <Text style={caption}>{t("compensated", { n: service.compensated })}</Text> : null}
        {service.recoveryMinutes != null ?
          <Text style={caption}>{t("median", { n: Math.round(service.recoveryMinutes) })}</Text> : null}
      </View>
      <View style={ui.wrap}>
        {service.surfaces.map(s => <Pressable key={s.id} accessibilityRole="button"
          accessibilityLabel={t("bySurface", { name: surface(s.id) })} accessibilityState={{ selected: filter === s.id }}
          onPress={() => { setFilter(filter === s.id ? undefined : s.id); setLimit(4); }}
          style={{ ...ui.row, gap: 6, borderRadius: 6, borderWidth: 1, borderColor: filter === s.id ? c.accent : c.border,
            paddingHorizontal: 8, minHeight: 32, backgroundColor: c.surface2 }}>
          <Text style={{ color: c.foreground, fontSize: small }}>{surface(s.id)}</Text>
          {badge(s.status)}
        </Pressable>)}
      </View>
      {filter ? <View style={ui.wrap}>
        <Text style={caption}>{t("filtered", { name: surface(filter), n: incidents.length })}</Text>
        <Button compact label={t("clear")} onPress={() => setFilter(undefined)} />
      </View> : null}
      {incidents.slice(0, limit).map(incident => <View key={incident.id} style={item}>
        <View style={{ ...ui.wrap, columnGap: 12 }}>
          {stage(incident.state) ? <Text style={caption}>{stage(incident.state)}</Text> : null}
          {incident.impact && Object.prototype.hasOwnProperty.call(en.impact,incident.impact) ?
            <Text style={caption}>{t(`impact.${incident.impact as keyof typeof en.impact}`)}</Text> : null}
          {incident.surfaces?.length ? <Text style={caption}>{incident.surfaces.map(surface).join(" · ")}</Text> : null}
          {incident.resolvedAt && incident.resolvedAt > incident.at ?
            <Text style={caption}>{t("duration",{n:Math.ceil((incident.resolvedAt-incident.at)/60000)})}</Text> : null}
        </View>
        <Text selectable style={{ fontSize: small, lineHeight: small + 6, color: c.foreground }}>{incident.name}</Text>
        <View style={{ ...ui.wrap, justifyContent: "space-between" }}>
          <Text style={caption}>{time.format(incident.at)}</Text>
          {incident.resolvedAt ? <Text style={caption}>{t("resolved", { time: time.format(incident.resolvedAt) })}</Text> : null}
          {incident.updates?.length ? <Button compact label={t("progress",{n:incident.updates.length})}
            icon={details===incident.id?"ChevronUp":"ChevronDown"} selected={details===incident.id}
            onPress={() => setDetails(details===incident.id?undefined:incident.id)} /> : null}
          {incident.url ? <SourceLink url={incident.url} title={t("report")} /> : null}
        </View>
        {details===incident.id ? incident.updates?.map((update,i)=><View key={i}
          style={{borderLeftWidth:2,borderColor:c.border,paddingLeft:10,paddingVertical:6,gap:4}}>
          <Text style={caption}>{[time.format(update.at),stage(update.state)].filter(Boolean).join(" · ")}</Text>
          <Text selectable style={{color:c.foreground,fontSize:small,lineHeight:small+6}}>{update.body}</Text>
        </View>) : null}
      </View>)}
      {limit < incidents.length ? <Button label={t("more")} compact onPress={() => setLimit(limit + 8)} /> : null}
    </> : null}
  </View>;
}

export function ResetHistory({ events, now, service }: {
  events: ResetEvent[]; now: number; service?: Service;
}) {
  const { t, locale, time, caption, heading, panel, item, c, base, small } = useHistory();
  const [group, setGroup] = useState<Group>("all");
  const [source, setSource] = useState<Source | null>(null);
  const [date, setDate] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(8);
  const filterDay = (day: number | null) => { setDate(day); setLimit(8); };
  const reason = (event:ResetEvent) => (event.reasons??[]).flatMap(id =>
    Object.prototype.hasOwnProperty.call(en.reason,id) ? [t(`reason.${id as keyof typeof en.reason}`)] : []);
  const term = search.toLowerCase().trim();
  const filtered = events.filter(e => matches(e, group) && (!source || e.sources.includes(source)) &&
    (!term || [e.text,e.url,...reason(e)].join(" ").toLowerCase().includes(term)));
  const rows = posts(filtered.filter(e => date === null || new Date(e.at).setHours(0, 0, 0, 0) === date));
  return <>
    {service ? <StatusHistory service={service} /> : null}
    <ResetCalendar events={events} now={now} selected={date} onSelect={filterDay} />
    {events.length ? <View style={panel}>
      <View style={{ ...ui.wrap, justifyContent: "space-between" }}>
        <Text style={heading}>{t("history")} · {rows.length}</Text>
        <View style={{ ...ui.wrap, maxWidth: "100%" }}>
          {[null, ...sites].map(site => <Button compact key={site ?? "all"} label={site ?? t("sources")}
            selected={source === site} onPress={() => { setSource(site); setLimit(8); }} />)}
        </View>
      </View>
      <View style={ui.wrap}>
        {groups.map(id => <Button key={id} compact label={t(id)} selected={group === id}
          onPress={() => { setGroup(id); setLimit(8); }} />)}
      </View>
      <View style={{...ui.row,borderWidth:1,borderRadius:8,borderColor:c.border,paddingHorizontal:10}}>
        <Icon name="Search" size={15} color={c.foregroundMuted}/>
        <TextInput accessibilityLabel={t("search")} value={search} placeholder={t("search")} autoCapitalize="none"
          autoCorrect={false} placeholderTextColor={c.foregroundMuted} style={{...ui.grow,minHeight:36,color:c.foreground,fontSize:small}}
          onChangeText={s=>{setSearch(s);setLimit(8)}}/>
        {search?<Button compact label={t("clearSearch")} onPress={()=>setSearch("")}/>:null}
      </View>
      {!rows.length ? <View style={{ ...ui.wrap, justifyContent: "space-between" }}>
        <Text style={caption}>{t("none")}</Text>
        <Button compact label={t("clear")} onPress={() => { setGroup("all"); setSource(null); setSearch(""); filterDay(null); }} />
      </View> : null}
      {rows.slice(0, limit).map(row => {
        const [event] = row;
        const targets = [...new Set(row.flatMap(e => e.target ? [e.target] : []))].sort((a,b)=>a-b);
        const kinds = new Set(row.map(e => e.kind === "banked" && !e.confirmed ?
          e.grant === "arriving" ? "arriving" : e.grant === "update" ? "update" : "pending" : e.kind));
        const milestone = row.find(e => e.users);
        const users = milestone?.users;
        const reasons = [...new Set(row.flatMap(reason))];
        const announced = row.find(e=>e.announced)?.announced;
        const watch = row.find(e=>e.kind==="watch");
        const incidentUrl = row.find(e=>e.incidentUrl)?.incidentUrl;
        const sources = [...new Set(row.flatMap(e => e.sources))];
        const audience = [...new Set(row.flatMap(e => e.audience ?? []))].flatMap(id =>
          Object.prototype.hasOwnProperty.call(en.audience,id) ? [t(`audience.${id as keyof typeof en.audience}`)] : []);
        return <View key={event.id} style={item}>
          <View style={{ ...ui.wrap, columnGap: 10 }}>
            {[...kinds].map(kind => {
              const color = kind === "regular" ? c.statusSuccess : kind === "banked" ? c.statusWarning : c.foreground;
              return <Text key={kind} style={{ fontSize: small, fontWeight: "600", color }}>{t(`types.${kind}`)}</Text>;
            })}
            <Text style={caption}>{time.format(event.at)}</Text>
            {row.some(e=>e.observed)?<Text style={caption}>{t("observed")}</Text>:null}
            {announced?<Text style={caption}>{t("announced",{time:time.format(announced)})}</Text>:null}
            {targets.map(target => <Text key={target} style={caption}>{t("target", { time: time.format(target) })}</Text>)}
            {watch?.watchWindow?<Text style={caption}>{watch.watchWindow}</Text>:null}
            {watch?.watchChance!=null?<Text style={caption}>{t("chance",{n:watch.watchChance})}</Text>:null}
            {watch?.expires?<Text style={caption}>{t("until",{time:time.format(watch.expires)})}</Text>:null}
            {users ? <Text style={caption}>{t("users", { n: (users * 1e6).toLocaleString(locale, { notation: "compact" }) })}</Text> : null}
            {milestone?.growth && milestone.gapDays != null?<Text style={caption}>{t("growth", {
              n:(milestone.growth*1e6).toLocaleString(locale,{notation:"compact"}),d:milestone.gapDays})}</Text>:null}
            {reasons.length?<Text style={caption}>{reasons.join(" · ")}</Text>:null}
            {audience.length ? <Text style={caption}>{audience.join(" · ")}</Text> : null}
          </View>
          <Text selectable style={{ fontSize: base, lineHeight: base + 6, color: c.foreground }}>{event.text}</Text>
          <View style={{ ...ui.wrap, justifyContent: "space-between" }}>
            <Text style={caption}>{sources.join(" · ")}</Text>
            {incidentUrl ? <SourceLink url={incidentUrl} title={t("report")} /> : null}
            {event.url ? <SourceLink url={event.url} /> : null}
          </View>
        </View>;
      })}
      {limit < rows.length ? <Button label={t("more")} compact onPress={() => setLimit(limit + 12)} /> : null}
    </View> : null}
  </>;
}
