import { useTranslation, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { Answers, Route } from "../../shared/timeline.ts";
import { useDashboard } from "../data.ts";
import { accountName } from "../format.ts";
import { accountMessages } from "../accountMessages.ts";
import { messages } from "../messages.ts";
import { Bar, ConsoleTheme, ui, useTheme } from "../ui.tsx";
import { useMessages } from "./messages.ts";
import type { projectTasks, Tool } from "./model.ts";

export function AnswerCard({ entries }: Answers) {
  const { c, small, base } = useTheme();
  const { t } = useMessages();
  return <View style={{ ...ui.panel, backgroundColor: c.surface1, borderColor: c.border }}>
    <View style={ui.row}>
      <Icon name="MessageCircleCheck" size={15} color={c.statusSuccess} />
      <Text style={{ fontWeight: "600", fontSize: small, color: c.foregroundMuted }}>{t("answered")}</Text>
    </View>
    {entries.map((entry, i) => <View key={i} style={{ gap: 6 }}>
      {entry.header !== entry.question ? <Text style={{ color: c.foregroundMuted, fontSize: small }}>{entry.header}</Text> : null}
      <Text selectable style={{ color: c.foreground, fontSize: base, fontWeight: "500" }}>{entry.question}</Text>
      {entry.answers.map((answer, j) => <View key={j} style={ui.row}>
        <Icon name="Check" color={c.statusSuccess} size={14} />
        <Text selectable style={{ ...ui.grow, fontSize: small, color: c.foreground }}>{answer}</Text>
      </View>)}
    </View>)}
  </View>;
}

export function AnswerItem({ item, theme }: PluginTimelineItemProps<Answers>) {
  return <ConsoleTheme.Provider value={theme}><AnswerCard {...item.data} /></ConsoleTheme.Provider>;
}

export function RouteItem({ host, item, theme }: PluginTimelineItemProps<Route>) {
  const { t } = useTranslation(messages);
  const { t: accountText } = useTranslation(accountMessages);
  const { t: label } = useMessages();
  const { data } = useDashboard(host.id);
  const { from, to, reason } = item.data;
  const name = (id?: string) => {
    if (!id) return "";
    if (data?.hiddenIds?.includes(id)) return accountText("visibility.hidden");
    const account = data?.accounts.find(a => a.id === id);
    return account && data ? accountName(account, data.accounts) : label("owner", { suffix: id.slice(-6) });
  };
  const warning = reason === "loginFailed" || reason === "cooldown";
  const c = theme.colors;
  return <View style={{ ...ui.row, paddingVertical: 5 }}>
    <Icon name={warning ? "TriangleAlert" : reason === "retry" ? "RefreshCw" : "ArrowRightLeft"}
      size={14} color={warning ? c.statusWarning : c.foregroundMuted} />
    <Text style={{ ...ui.grow, fontSize: theme.fontSize?.sm ?? 12, color: c.foregroundMuted }}>
      {t(`notice.${reason}`)} · {[name(from), from !== to && name(to)].filter(Boolean).join(" → ")}
    </Text>
  </View>;
}

export function RetryItem({ theme }: PluginTimelineItemProps) {
  const { t } = useMessages();
  return <View style={ui.row}>
    <Icon name="RefreshCw" size={13} color={theme.colors.statusSuccess} />
    <Text style={{ fontSize: theme.fontSize?.sm ?? 12, color: theme.colors.foregroundMuted }}>{t("recovered")}</Text>
  </View>;
}

export function Steps({ steps }: Pick<ReturnType<typeof projectTasks>, "steps">) {
  const { c, base, small } = useTheme();
  const { t, locale } = useMessages();
  const [collapsed, setCollapsed] = useState(false);
  const completed = steps.filter(step => step.completed || step.status === "completed").length;
  const ratio = t("progress", { done: completed.toLocaleString(locale), total: steps.length.toLocaleString(locale) });
  return <View style={{ ...ui.panel, borderColor: c.border, backgroundColor: c.surface1 }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: !collapsed }}
      onPress={() => setCollapsed(!collapsed)} style={ui.row}>
      <Icon name="ListChecks" size={16} color={c.foreground} />
      <Text style={{ ...ui.grow, fontSize: base, fontWeight: "600", color: c.foreground }}>{t("tasks")}</Text>
      <Text accessibilityLiveRegion="polite" style={{ ...ui.num, fontSize: small, color: c.foregroundMuted }}>{ratio}</Text>
      <Icon name={collapsed ? "ChevronDown" : "ChevronUp"} color={c.foregroundMuted} size={14} />
    </Pressable>
    <Bar value={completed * 100 / steps.length} color={completed === steps.length ? c.statusSuccess : c.accent} />
    {steps.map((step, index) => {
      const done = step.completed || step.status === "completed";
      const active = !done && step.status === "in_progress";
      if (collapsed && !active) return null;
      const text = active && step.activeForm || step.text;
      const label = t(done ? "doneStep" : active ? "activeStep" : "pendingStep");
      return <View key={step.id ?? index} style={{ ...ui.row, alignItems: "flex-start" }} accessible
        accessibilityLabel={t("confirmStep", { label, step: text })}>
        <Icon name={done ? "CircleCheck" : active ? "CircleDot" : "Circle"} size={15}
          color={done ? c.statusSuccess : active ? c.accent : c.foregroundMuted} />
        <Text selectable style={{ ...ui.grow, color: done ? c.foregroundMuted : c.foreground, fontSize: small,
          fontWeight: active ? "600" : "400", lineHeight: small + 5 }}>{text}</Text>
      </View>;
    })}
  </View>;
}

export function Tools({ calls, children }: { calls: Tool[]; children?: boolean }) {
  const { t, locale } = useMessages();
  const { c, small, base } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const summary: { tool: Tool; n: number }[] = [];
  for (const tool of calls) {
    const previous = summary.at(-1);
    if (!children && !expanded && previous && previous.tool.name === tool.name && previous.tool.type === tool.type &&
        previous.tool.status === "completed" && tool.status === "completed") previous.n++;
    else summary.push({ tool, n: 1 });
  }
  const expandable = expanded || summary.length > 6 || summary.length !== calls.length;
  const title = t(children ? "subagents" : "tool");
  return <View style={{ gap: 9 }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }} disabled={!expandable}
      onPress={() => setExpanded(!expanded)} style={ui.row}>
      <Icon name={children ? "Bot" : "Wrench"} size={15} color={c.foregroundMuted} />
      <Text style={{ ...ui.grow, fontSize: base, color: c.foreground, fontWeight: "600" }}>{title} · {calls.length.toLocaleString(locale)}</Text>
      {expandable ? <Icon name={expanded ? "ChevronUp" : "ChevronDown"} color={c.foregroundMuted} size={15} /> : null}
    </Pressable>
    {(expanded ? summary : summary.slice(0, 6)).map(({ tool, n }) => {
      const name = Object.hasOwn(icons, tool.type) ? t(`callType.${tool.type as keyof typeof icons}`) : tool.name;
      const status = t(tool.status === "failed" ? "failedTool" : tool.status);
      const color = tool.status === "failed" ? c.statusDanger : tool.status === "running" ? c.accent : c.foregroundMuted;
      const details = [tool.title, tool.child?.slice(-6), tool.steps ? t("actions", { n: tool.steps.toLocaleString(locale) }) : null];
      const label = n > 1 ? t("toolCount", { name, n: n.toLocaleString(locale) }) : [name, ...details].filter(Boolean).join(" · ");
      return <View key={tool.id} style={ui.row}>
        <Icon name={icons[tool.type as keyof typeof icons] ?? "Wrench"} size={14} color={color} />
        <Text numberOfLines={expanded ? undefined : 2} style={{ ...ui.grow, fontSize: small, color: c.foreground }}>{label}</Text>
        <Text style={{ fontSize: small, color }}>{status}</Text>
      </View>;
    })}
  </View>;
}

const icons = {
  shell: "Terminal", read: "Eye", write: "PenLine", edit: "FilePen", search: "Search", fetch: "Globe", sub_agent: "Bot",
};
