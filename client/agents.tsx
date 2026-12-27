import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import {
  useAgent, useAgents, useRpc, useTranslation, useWorkspace, useWorkspaceLayout,
  type AgentRef, type Group, type PluginAgentPanelProps, type PluginClientContext,
  type PluginSurfaceProps, type PluginWorkspaceRowBadgeItemProps,
} from "@getpaseo/plugin/client";
import { FlatList, Icon, ScrollView, TextInput, WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useContext, useEffect, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Pressable, Text, View } from "react-native";
import type { SessionStat } from "../shared/types.ts";
import { dashboardRpc, statsRpc } from "../shared/contracts.ts";
import { rosterRpc } from "../shared/controls.ts";
import { reportModel } from "../shared/pricing.ts";
import { recordedChildren, type Recorded } from "./agentHistory.ts";
import { agentMessages } from "./agentMessages.ts";
import { attachments, ExcerptPill, FileBrowser, SubagentActivity } from "./artifacts/index.tsx";
import { PageVisible, useDashboard, useStats } from "./data.ts";
import { useFormat } from "./format.ts";
import { Button, ConsoleTheme, Notice, ui, Pending, useTheme } from "./ui.tsx";

type State = PluginAgentSnapshot["status"];
type Filter = State | "all" | "attention" | "recorded";
type Branch = { agent: AgentRef; level: number };
type Navigation = PluginSurfaceProps["navigation"];
const filters: Filter[] = ["all", "attention", "running", "initializing", "idle", "error", "closed", "recorded"];
const isChild = (a: PluginAgentSnapshot) => a.provider === "codex" && !!a.parentAgentId;
const running = (a: PluginAgentSnapshot) => a.status === "running" || a.status === "initializing";

function WorkspaceBadge({ host, workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const { t } = useTranslation(agentMessages);
  const agents = useAgents({
    hosts: [host.id], where: a => a.workspaceId === workspaceId && isChild(a) && running(a),
  });
  return agents.length ? <WorkspaceRowBadge icon="Bot" tone="success" label={String(agents.length)}
    accessibilityLabel={t("list.badge", { count: agents.length })} /> : null;
}

function branches(groups: readonly Group<AgentRef>[], root?: string) {
  const byParent = new Map(groups.map(g => [g.key, g.items]));
  const children = new Set(groups.flatMap(g => g.items.map(a => a.id)));
  const roots = root ? [root] : groups.map(g => g.key).filter(id => !children.has(id));
  const seen = new Set(root ? [root] : []);
  const rows: Branch[] = [];
  for (const id of roots) {
    const stack = [...(byParent.get(id) ?? [])].reverse().map(agent => ({agent, level: 1}));
    while (stack.length) {
      const row = stack.pop()!;
      if (seen.has(row.agent.id)) continue;
      seen.add(row.agent.id);
      rows.push(row);
      const child = byParent.get(row.agent.id) ?? [];
      for (let i = child.length - 1; i >= 0; i--) stack.push({agent: child[i], level: row.level + 1});
    }
  }
  return rows;
}

function Search({ value, change, label }: { value: string; change: (value: string) => void; label: string }) {
  const { c, small } = useTheme();
  return <View style={{ ...ui.row, borderRadius: 8, borderWidth: 1, borderColor: c.border, paddingHorizontal: 10 }}>
    <Icon name="Search" size={14} color={c.foregroundMuted} />
    <TextInput accessibilityLabel={label} placeholder={label} placeholderTextColor={c.foregroundMuted}
      value={value} onChangeText={change} autoCapitalize="none" autoCorrect={false} maxLength={256}
      style={{ ...ui.grow, color: c.foreground, minHeight: 34, fontSize: small }} />
  </View>;
}

function safeName(path: string) {
  const name = path.split(/[\\/]/).pop();
  if (!name || name.length > 120 || /[\x00-\x1f\x7f]/.test(name)) return;
  if (/^\.|(?:^|[._-])(?:id_rsa|id_ed25519|credentials?|secrets?|auth|tokens?|passwords?|api[_-]?keys?|private)(?:[._-]|$)|\.(?:pem|p12|pfx|key|env|kdbx|jks)$/i.test(name)) return;
  return name;
}

function Files({ session, workspace, navigation, overview, ownWorkspace, host }: {
  session: SessionStat; workspace: string; navigation?: Navigation; overview?: boolean; ownWorkspace: boolean; host: string;
}) {
  const { t } = useTranslation(agentMessages);
  const { c, small } = useTheme();
  const layout = useWorkspaceLayout(workspace);
  const root = useWorkspace(workspace, w => w.directory);
  const [failed, setFailed] = useState(false);
  const [search, setSearch] = useState("");
  const files = session.files.flatMap(raw => {
    const name = safeName(raw);
    if (!name) return [];
    const base = root?.replace(/\\/g, "/").replace(/\/$/, "");
    const path = raw.replace(/\\/g, "/");
    const relative = ownWorkspace && base && path.startsWith(base + "/") ? path.slice(base.length + 1) : undefined;
    const reveal = relative && relative.split("/").every(part => safeName(part) && !part.includes(":")) ? relative : undefined;
    return [{ name, reveal }];
  });
  const visible = files.filter(f => f.name.toLowerCase().includes(search.trim().toLowerCase()));
  const browse = (reveal?: string) => {
    try {
      layout.open({ panelId: "paseo/files", params: reveal ? { reveal } : {} }, { placement: { type: "explorer" } });
      layout.explorer.show();
      navigation?.openWorkspace({ workspaceId: workspace, serverId: host });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  };
  if (!files.length) return overview ? <Notice icon="Files">{t("files.empty")}</Notice> : null;
  return <View style={{ gap: 8 }}>
    <View style={{ ...ui.wrap, justifyContent: "space-between" }}>
      <Text style={{ color: c.foregroundMuted, fontSize: small }}>{t("files.count", { count: files.length })}</Text>
      {ownWorkspace ? <Button compact icon="FolderOpen" label={t("files.browse")} onPress={() => browse()} /> : null}
    </View>
    {files.length > 5 ? <Search label={t("files.search")} value={search} change={setSearch} /> : null}
    {failed ? <Notice warning>{t("files.failed")}</Notice> : null}
    {!visible.length ? <Notice>{t("files.noMatch")}</Notice> : null}
    {visible.map(({ name, reveal }) => <View key={reveal ?? name} style={ui.row}>
      <Icon name="FilePenLine" size={14} color={c.foregroundMuted} />
      <Text selectable style={{ ...ui.grow, fontSize: small, color: c.foreground }}>{name}</Text>
      {reveal ? <Pressable accessibilityRole="button" accessibilityLabel={t("files.open", { name })}
        onPress={() => browse(reveal)} hitSlop={6}>
        <Icon name="FolderSearch" size={16} color={c.foregroundMuted} />
      </Pressable> : null}
    </View>)}
  </View>;
}

function estimate(cost: number, locale: string) {
  return cost.toLocaleString(locale, {style: "currency", currency: "USD", maximumFractionDigits: cost < 1 ? 6 : 2});
}

function Billing({ session }: { session: SessionStat }) {
  const { t, locale } = useTranslation(agentMessages);
  const { c, small } = useTheme();
  const { tokens } = useFormat();
  const amount = session.cost == null ? undefined : estimate(session.cost, locale);
  return <View style={{ gap: 4 }}>
    <Text style={{ ...ui.num, color: c.foregroundMuted, fontSize: small }}>
      {t("details.usage", { input: tokens(session.input), cached: tokens(session.cached), output: tokens(session.output),
        reasoning: tokens(session.reasoning) })}
    </Text>
    <Text style={{ ...ui.num, color: c.foreground, fontSize: small }}>
      {[session.requests != null && t("details.calls", { n: session.requests.toLocaleString(locale) }),
        amount && t("details.amount", { amount }), session.unpricedTokens && t("details.unpriced", { n: tokens(session.unpricedTokens) })]
        .filter(Boolean).join(" · ")}
    </Text>
  </View>;
}

function Detail({ id, host, workspace, navigation, panel, showThread }: {
  id: string; host: string; workspace: string; navigation?: Navigation; panel?: PluginAgentPanelProps;
  showThread?: ListProps["showThread"];
}) {
  const { t } = useTranslation(agentMessages);
  const { c, small, base } = useTheme();
  const { modelName, stamp, tokens } = useFormat();
  const dashboard = useDashboard(host, id, 30_000);
  const thread = dashboard.data?.threadId;
  const stats = useStats(host, thread, !!thread);
  if (dashboard.isPending || thread && stats.isPending) return <Pending />;
  if (dashboard.isError || thread && stats.isError) return <View style={{ gap: 8 }}>
    <Notice warning>{t("list.failed")}</Notice>
    <Button compact label={t("list.retry")} onPress={() => {
      void dashboard.refetch();
      if (thread) void stats.refetch();
    }} />
  </View>;
  const session = thread && stats.data?.sessions.find(item => item.threadId === thread);
  if (!session) return <Notice>{t("details.noSession")}</Notice>;
  const children = panel ? stats.data?.sessions.filter(s => s.parentId === session.threadId && s.files.some(safeName)) ?? [] : [];
  return <View style={{ gap: 12 }}>
    {[session, ...children].map(s => <View key={s.threadId} style={{ ...ui.panel, borderColor: c.border, backgroundColor: c.surface1 }}>
      <View style={{ ...ui.wrap, justifyContent: "space-between" }}>
        <Text style={{ fontSize: base, fontWeight: "600", color: c.foreground }}>
          {[panel && (s === session ? t("files.session") : t("files.child", { id: s.threadId.slice(-6) })), modelName(s.model)].filter(Boolean).join(" · ")}
        </Text>
        <Text style={{ ...ui.num, fontSize: small, color: c.foreground }}>{t("details.tokens", { amount: tokens(s.input + s.output) })}</Text>
      </View>
      {panel ? <Text style={{ color: c.foregroundMuted, fontSize: small }}>{t("files.updated", { time: stamp(s.updatedAt) })}</Text> : null}
      <Billing session={s} />
      <Files host={host} session={s} ownWorkspace={s === session} workspace={workspace} navigation={navigation} overview={!!panel} />
      {panel || showThread ? <Button compact icon="ChartColumn" label={t("details.openStats")}
        onPress={() => showThread ? showThread(s.threadId) : panel?.openScreen({ screenId: "console", params: { tab: "stats", thread: s.threadId } })} /> : null}
    </View>)}
  </View>;
}

function Child({ row: { agent, level }, navigation, showThread }: {
  row: Branch; navigation?: Navigation; showThread?: ListProps["showThread"];
}) {
  const { t } = useTranslation(agentMessages);
  const { stamp, modelName } = useFormat();
  const { c, tiny, small, base } = useTheme();
  const [open, setOpen] = useState(false);
  const item = useAgent(agent);
  const parent = useAgent(item?.parentAgent ?? "", a => a.title);
  if (!item) return null;
  const label = item.title ?? t("list.unnamed", { id: item.id.slice(-8) });
  const color = item.status === "error" ? c.statusDanger : item.requiresAttention ? c.statusWarning :
    running(item) ? c.statusSuccess : c.foregroundMuted;
  const parentId = item.parentAgentId;
  const parentLabel = parentId && t("list.parent", { name: parent ?? parentId.slice(-8) });
  const go = (agentId: string) => navigation?.openAgent({ agentId, serverId: agent.hostId });
  return (
    <View style={{ marginLeft: Math.min(3, level - 1) * 12, paddingVertical: 11, gap: 10, borderBottomWidth: 1, borderColor: c.border }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={t("list.details", { name: label })}
        onPress={() => setOpen(!open)} style={({ pressed }) => ({ ...ui.row, opacity: pressed ? 0.65 : 1 })}>
        <Icon name={level > 1 ? "CornerDownRight" : "Bot"} size={17} color={color} />
        <View style={{ ...ui.grow, gap: 5 }}>
          <Text numberOfLines={2} style={{ fontSize: base, fontWeight: "600", color: c.foreground }}>{label}</Text>
          <Text numberOfLines={1} style={{ ...ui.num, color: c.foregroundMuted, fontSize: tiny }}>
            {[level > 1 && t("list.level", { level }), item.model && modelName(item.model), stamp(Date.parse(item.lastActivityAt))].filter(Boolean).join(" · ")}
          </Text>
          {!open && parentLabel ? <Text numberOfLines={1} style={{ fontSize: small, color: c.foregroundMuted }}>{parentLabel}</Text> : null}
        </View>
        <View style={{ gap: 3, maxWidth: "34%", alignItems: "flex-end" }}>
          <Text style={{ color, fontWeight: "500", fontSize: small }}>{t(`status.${item.status}`)}</Text>
          {item.requiresAttention ? <Text style={{ fontSize: tiny, color: c.statusWarning }}>{t("list.attention")}</Text> : null}
        </View>
        <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={c.foregroundMuted} />
      </Pressable>
      {open ? <>
        {navigation ? <View style={ui.wrap}>
          <Button compact primary icon="ArrowUpRight" label={t("list.open")} accessibilityLabel={t("list.openAgent", { name: label })}
            onPress={() => go(agent.id)} />
          {parentLabel && parentId && item.parentAgent ? <Button compact icon="CornerLeftUp" label={parentLabel}
            onPress={() => go(parentId)} /> : null}
        </View> : null}
        {parentId ? <SubagentActivity parent={parentId} context={{ host: agent.hostId, agentId: agent.id, workspaceId: item.workspaceId }} /> : null}
        <FileBrowser context={{ host: agent.hostId, agentId: agent.id, workspaceId: item.workspaceId, navigation }} />
        <Detail id={agent.id} host={agent.hostId} workspace={item.workspaceId} navigation={navigation} showThread={showThread} />
      </> : null}
    </View>
  );
}

type ListProps = PluginSurfaceProps & {
  panel?: PluginAgentPanelProps;
  showThread?: (thread: string) => void;
};

function RecordedChild({ host, row: { session, parent }, navigation, panel, showThread, active, toggle, filterParent }: {
  host: string; row: Recorded; navigation?: Navigation; panel?: PluginAgentPanelProps;
  showThread?: ListProps["showThread"]; active: boolean; toggle: () => void;
  filterParent?: (thread: string) => void;
}) {
  const { t, locale } = useTranslation(agentMessages);
  const { c, small, base, tiny } = useTheme();
  const { modelName, stamp, tokens } = useFormat();
  const label = modelName(reportModel(session.model)) + " · " + session.threadId.slice(-6);
  const owner = panel
    ? { id: panel.params.agentId, workspaceId: panel.workspaceId }
    : parent;
  const name = parent?.title ?? session.parentId?.slice(-6);
  return <View style={{ borderBottomWidth: 1, borderColor: c.border }}>
    <Pressable accessibilityRole="button" accessibilityLabel={t("list.details", { name: label })}
      accessibilityState={{ expanded: active }} onPress={toggle}
      style={({ pressed }) => ({ ...ui.row, paddingVertical: 12, opacity: pressed ? 0.65 : 1 })}>
      <Icon name="GitBranch" color={c.foregroundMuted} size={16} />
      <View style={{ ...ui.grow, gap: 4 }}>
        <Text numberOfLines={2} style={{ fontSize: base, fontWeight: "600", color: c.foreground }}>{label}</Text>
        <Text style={{ fontSize: tiny, color: c.foregroundMuted }}>
          {[stamp(session.updatedAt), session.requests != null && t("details.calls", {n: session.requests.toLocaleString(locale)})].filter(Boolean).join(" · ")}
        </Text>
        {!panel && name ? <Text numberOfLines={1} style={{ fontSize: small, color: c.foregroundMuted }}>
          {t("list.parent", { name })}
        </Text> : null}
      </View>
      <View style={{gap: 4, maxWidth: "36%", alignItems: "flex-end"}}>
        <Text style={{ ...ui.num, fontSize: small, color: c.foreground }}>{t("details.tokens", {amount: tokens(session.input + session.output)})}</Text>
        {session.cost != null && !session.unpricedTokens ? <Text style={{ ...ui.num, fontSize: small, color: c.foregroundMuted }}>
          {estimate(session.cost, locale)}
        </Text> : null}
      </View>
      <Icon name={active ? "ChevronUp" : "ChevronDown"} color={c.foregroundMuted} size={14} />
    </Pressable>
    {active ? <View style={{gap: 10, paddingBottom: 12}}>
      <Billing session={session} />
      <View style={ui.wrap}>
        {showThread ? <Button compact icon="ChartColumn" label={t("details.openStats")}
          onPress={() => showThread(session.threadId)} /> : null}
        {!panel && navigation && parent ? <Button compact icon="CornerLeftUp" label={t("recorded.openParent")}
          onPress={() => navigation.openAgent({agentId: parent.id, serverId: host})} /> : null}
        {filterParent && session.parentId ? <Button compact icon="ListFilter" label={t("recorded.siblings")}
          onPress={() => filterParent(session.parentId!)} /> : null}
      </View>
      {owner?.workspaceId ? <SubagentActivity parent={owner.id} childThread={session.threadId}
        context={{host, agentId: owner.id, workspaceId: owner.workspaceId}} /> : null}
    </View> : null}
  </View>;
}

export function Agents({ host, navigation, panel, showThread: onThread }: ListProps) {
  const { t, locale } = useTranslation(agentMessages);
  const { c, small } = useTheme();
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string>();
  const [family, setFamily] = useState<string>();
  const needle = search.trim().toLowerCase();
  useEffect(() => {
    if (!needle) { setQuery(""); return; }
    const timer = setTimeout(() => setQuery(needle), 200);
    return () => clearTimeout(timer);
  }, [needle]);
  const tree = useAgents({ hosts: [host.id], where: isChild, orderBy: ["lastActivityAt", "desc"], groupBy: a => a.parentAgentId! });
  const list = branches(tree, panel?.params.agentId);
  const ids = new Set(list.map(item => item.agent.id));
  const enabled = useContext(PageVisible);
  const roster = useRpc(rosterRpc);
  const owners = useQuery({
    queryKey: ["codex-console", host.id, "roster"], queryFn: () => roster({}),
    staleTime: 15_000, refetchInterval: 30_000, enabled: enabled && (!panel || !!ids.size), retry: 1,
  });
  const dashboard = useRpc(dashboardRpc);
  const agentId = panel?.params.agentId;
  const parent = useQuery({
    queryKey: ["codex-console", host.id, "accounts", agentId], queryFn: () => dashboard({agentId}),
    select: data => data.threadId ?? null,
    staleTime: 10_000, refetchInterval: 30_000, enabled: enabled && !!panel, retry: 1,
  });
  const parentThread = panel ? parent.data ?? undefined : family;
  const showThread = panel
    ? (thread: string) => panel.openScreen({screenId: "console", params: {tab: "stats", thread}})
    : onThread;
  const liveThreads = new Map(owners.data?.sessions.map(row => [row.id, row.threadId]));
  const groups = useAgents({
    hosts: [host.id],
    where: a => ids.has(a.id) && (!needle || [a.title, a.id, a.model, liveThreads.get(a.id)].some(field => field?.toLowerCase().includes(needle))),
    groupBy: a => ["all", a.status, ...(a.requiresAttention ? ["attention"] : [])],
  });
  const byState = new Map(groups.map(group => [group.key, group.items]));
  const selected = new Set(byState.get(filter)?.map(item => item.id));
  const read = useRpc(statsRpc);
  const canRead = !panel || !!parentThread;
  const history = useInfiniteQuery({
    queryKey: ["codex-console", host.id, "children", parentThread, query],
    queryFn: ({pageParam}) => read({scope: "subagent", days: 30, parentThread, sessionOffset: pageParam, sessionSearch: query || undefined}),
    initialPageParam: 0,
    getNextPageParam: (page, _, offset) => {
      const next = offset + page.sessions.length;
      return page.sessions.length && next < (page.sessionCount ?? 0) ? next : undefined;
    },
    staleTime: 15_000, refetchInterval: panel ? 15_000 : 60_000, retry: 1, enabled: enabled && canRead,
  });
  const records = canRead && query === needle
    ? recordedChildren(history.data?.pages.flatMap(page => page.sessions) ?? [], owners.data?.sessions ?? [], family ? new Set() : ids, parentThread)
    : [];
  const showRecords = filter === "all" || filter === "recorded";
  const pending = panel && parent.isPending || canRead && (history.isPending || needle !== query);
  const failed = panel && parent.isError || canRead && history.isError && !history.isFetchNextPageError;
  const visible: (Branch | Recorded)[] = family ? [] : list.filter(branch => selected.has(branch.agent.id));
  if (showRecords) visible.push(...records);
  const empty = !family && !list.length && !records.length && !needle && !(canRead && history.hasNextPage);
  const more = showRecords && canRead && query === needle && history.hasNextPage;
  return (
    <FlatList key={family ?? "all"} style={ui.grow} data={visible} keyExtractor={row => "agent" in row ? row.agent.key : "thread:" + row.session.threadId}
      keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 24 }}
      ListHeaderComponent={<View style={{ gap: 10, paddingBottom: 12, borderBottomColor: c.border, borderBottomWidth: 1 }}>
        <View style={ui.row}>
          <Text style={{ ...ui.grow, fontSize: small, color: c.foregroundMuted }}>{t("recorded.title")}</Text>
          <Button compact icon="RefreshCw" label={t("art.refresh")} disabled={canRead && history.isFetching || !!panel && parent.isFetching}
            onPress={() => {
              if (panel) void parent.refetch();
              if (canRead) void history.refetch();
              if (!panel || ids.size) void owners.refetch();
            }} />
        </View>
        <Search label={t(list.length && !family ? "list.search" : "recorded.search")} value={search} change={setSearch} />
        {family ? <View style={ui.wrap}>
          <Button compact selected icon="X" label={t("list.parent", {name: family.slice(-6)})} onPress={()=>setFamily(undefined)} />
        </View> : list.length || filter !== "all" ? <View style={ui.wrap}>
          {filters.map(id => {
            const count = (byState.get(id)?.length ?? 0) + (id === "all" || id === "recorded" ? records.length : 0);
            if (!count && id !== "all" && id !== filter) return null;
            const label = id === "all" || id === "attention" || id === "recorded" ? t(`list.${id}`) : t(`status.${id}`);
            return <Button compact key={id} label={label + "  " + count.toLocaleString(locale)} selected={filter === id} onPress={() => setFilter(id)} />;
          })}
        </View> : null}
        {failed ? <Notice warning>{t("list.failed")}</Notice> : null}
      </View>}
      ListEmptyComponent={showRecords && pending ? <Pending /> : failed || more ? null : <View style={{ gap: 12, paddingVertical: 14 }}>
        <Notice icon={empty ? "Bot" : "Search"}>{t(empty ? panel ? "list.noChildren" : "list.empty" : "list.noMatch")}</Notice>
        {!empty ? <Button label={t("list.clear")} onPress={() => { setFilter("all"); setSearch(""); setFamily(undefined); }} /> : null}
      </View>}
      ListFooterComponent={more ? <View style={{ paddingVertical: 12 }}>
        <Button label={t(history.isFetchNextPageError ? "list.retry" : "recorded.more")} busy={history.isFetchingNextPage}
          disabled={history.isFetching} onPress={() => void history.fetchNextPage()} />
      </View> : null}
      renderItem={({ item }) => "agent" in item ? <Child row={item} navigation={navigation} showThread={showThread} />
        : <RecordedChild row={item} host={host.id} panel={panel} navigation={navigation} showThread={showThread}
          filterParent={panel || family ? undefined : id => {setFamily(id); setFilter("all"); setSearch(""); setExpanded(undefined)}}
          active={expanded === item.session.threadId} toggle={() => setExpanded(expanded === item.session.threadId ? undefined : item.session.threadId)} />} />
  );
}

function AgentPanel({ props, files }: { props: PluginAgentPanelProps; files?: boolean }) {
  const { t } = useTranslation(agentMessages);
  const id = props.params.agentId;
  const provider = useAgent(id, a => a.provider);
  return <ConsoleTheme.Provider value={props.theme}>
    <View key={id} style={{ ...ui.grow, padding: 14, backgroundColor: props.theme.colors.surface0 }}>
      {!provider ? <Pending /> : provider !== "codex" ? <Notice>{t("details.notCodex")}</Notice> :
        files ? <ScrollView contentContainerStyle={{ paddingBottom: 20 }}>
          <FileBrowser context={{ host: props.host.id, workspaceId: props.workspaceId, agentId: id }} panel={props} />
          <Detail id={id} host={props.host.id} workspace={props.workspaceId} panel={props} />
        </ScrollView> : <Agents {...props} panel={props} />}
    </View>
  </ConsoleTheme.Provider>;
}

export function registerAgents(client: PluginClientContext): () => void {
  const title = agentMessages.message("title");
  const remove = [
    client.addAttachmentSource(attachments),
    client.addComposerPillItem({ id: "artifact-excerpts", title: agentMessages.message("art.addExcerpts"), Component: ExcerptPill }),
    client.addCommandCenterItem({ id: "browse-artifacts", title: agentMessages.message("artifacts"), icon: "Files", context: "agent",
      onSelect({ agent, workspaceLayout }) {
        if (agent.provider !== "codex") return;
        workspaceLayout.open({ panelId: "recent-files", params: { agentId: agent.id } }, { placement: { type: "explorer" } });
        workspaceLayout.explorer.show();
      } }),
    client.addWorkspaceRowBadgeItem({ id: "active-subagents", title, icon: "Bot", Component: WorkspaceBadge }),
    client.addAgentPanel({
      id: "subagents", title, icon: "Bot", locations: ["explorer", "workspace"],
      Component: props => <AgentPanel props={props} />,
    }),
    client.addAgentPanel({
      id: "recent-files", title: agentMessages.message("artifacts"), icon: "Files", locations: ["explorer", "workspace"],
      Component: props => <AgentPanel props={props} files />,
    }),
  ];
  return () => remove.forEach(cleanup => void cleanup());
}
