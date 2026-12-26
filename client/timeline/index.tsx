import {
  useAgent, useAgents, usePaseo, useWorkspaceLayout,
  type PluginAgentPanelProps, type PluginClientContext, type PluginScreenProps,
  type PluginWorkspaceRowBadgeItemProps, type PluginComposerPillItemProps, type PluginComposerPillPopoverProps,
} from "@getpaseo/plugin/client";
import { ComposerPill, Icon, Markdown, ScrollView, WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useQueries } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  answersSchema, questionKind, retryKind, retrySchema, routeKind, routeSchema,
} from "../../shared/timeline.ts";
import { Button, ConsoleTheme, Notice, ui, Pending, useTheme } from "../ui.tsx";
import { key, readQuestions, useActivity, usePending } from "./activity.ts";
import { AnswerCard, AnswerItem, RetryItem, RouteItem, Steps, Tools } from "./cards.tsx";
import { timelineMessages as messages, useMessages } from "./messages.ts";
import { transformTool } from "./model.ts";
import { PendingForms } from "./questions.tsx";

const panelId = "codex-tasks";
const screenId = "codex-questions";

function TaskPopover({ agentId, workspaceId, host, theme, close, layout }: PluginComposerPillPopoverProps) {
  const { t } = useMessages();
  const workspace = useWorkspaceLayout(workspaceId);
  const pending = usePending(host.id, agentId);
  const query = useActivity(host.id, agentId);
  const open = (id: string) => {
    close();
    workspace.open({ panelId: id, params: { agentId } }, { placement: { type: "explorer" } });
    workspace.explorer.show();
  };
  return <ConsoleTheme.Provider value={theme}>
    <ScrollView keyboardShouldPersistTaps="handled" style={{ width: layout.compact ? "100%" : 346, maxHeight: 480 }}
      contentContainerStyle={{ gap: 10, padding: 12 }}>
      <PendingForms pending={pending} agentId={agentId} />
      {query.data?.steps.length ? <Steps steps={query.data.steps} /> : null}
      {query.isError ? <Button label={t("retry")} onPress={query.refresh} /> : null}
      <View style={ui.wrap}>
        <Button compact icon="ListChecks" label={t("title")} onPress={() => open(panelId)} />
        <Button compact icon="Files" label={t("artifacts")} onPress={() => open("recent-files")} />
        {query.data?.agents.length ? <Button compact icon="Bot" label={t("subagents")} onPress={() => open("subagents")} /> : null}
      </View>
    </ScrollView>
  </ConsoleTheme.Provider>;
}

function TaskProgress({ agentId, host, openPopover }: PluginComposerPillItemProps) {
  const { t, locale } = useMessages();
  const query = useActivity(host.id, agentId);
  const pending = usePending(host.id, agentId);
  const steps = query.data?.steps ?? [];
  const n = pending.data?.length ?? 0;
  if (!steps.length && !n) return null;
  const done = steps.filter(s => s.status === "completed" || s.completed).length;
  const progress = t("progress", { done: done.toLocaleString(locale), total: steps.length.toLocaleString(locale) });
  const name = n ? t("pending", { count: n }) : progress;
  const current = steps.find(s => s.status === "in_progress" && !s.completed);
  return <ComposerPill icon={n ? "CircleHelp" : "ListChecks"} label={name}
    title={[name, current?.activeForm || current?.text].filter(Boolean).join(" · ")} onPress={() => openPopover(TaskPopover)} />;
}

function TaskPill(props: PluginComposerPillItemProps) {
  const codex = useAgent(props.agentId, item => item.provider === "codex");
  return codex ? <TaskProgress {...props} /> : null;
}

function Activity({ host, workspaceId, params, navigation }: PluginAgentPanelProps) {
  const { c, base } = useTheme();
  const { t } = useMessages();
  const [showPlan, setShowPlan] = useState(false);
  const [showAnswers, setShowAnswers] = useState(false);
  const id = params.agentId;
  const layout = useWorkspaceLayout(workspaceId);
  const query = useActivity(host.id, id);
  const { data } = query;
  const pending = usePending(host.id, id);
  const empty = !data?.steps.length && !data?.plan && !data?.replies.length &&
    !data?.agents.length && !data?.tools.length && !pending.data?.length;
  return <ScrollView style={ui.grow} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 16, paddingBottom: 28 }}>
    <View style={ui.wrap}>
      <Button compact label={t("refresh")} icon="RefreshCw" busy={query.isFetching}
        onPress={() => { query.refresh(); void pending.refetch(); }} />
      <Button compact label={t("artifacts")} icon="Files" onPress={() => {
        layout.open({ panelId: "recent-files", params: { agentId: id } }, { placement: { type: "explorer" } });
        layout.explorer.show();
      }} />
      {navigation ? <Button compact label={t("original")} icon="ArrowUpRight"
        onPress={() => navigation.openAgent({ agentId: id, serverId: host.id })} /> : null}
    </View>
    <PendingForms pending={pending} agentId={id} />
    {query.offline ? <Notice warning>{t("liveFailed")}</Notice> : null}
    {query.isPending ? <Pending /> : query.isError ?
      <Button label={t("retry")} onPress={query.refresh} /> : empty ? <Notice>{t("empty")}</Notice> : null}
    {data?.steps.length ? <Steps steps={data.steps} /> : null}
    {data?.plan ? <View style={{ gap: 8 }}>
      <Pressable style={ui.row} accessibilityRole="button" accessibilityState={{ expanded: showPlan }} onPress={() => setShowPlan(!showPlan)}>
        <Icon name="NotebookPen" color={c.foregroundMuted} size={16} />
        <Text style={{ ...ui.grow, fontSize: base, fontWeight: "600", color: c.foreground }}>{t("plan")}</Text>
        <Icon name={showPlan ? "ChevronUp" : "ChevronDown"} color={c.foregroundMuted} size={14} />
      </Pressable>
      {showPlan ? <Markdown>{data.plan.replace(/[!<]/g, char => char === "!" ? "&#33;" : "&lt;")}</Markdown> : null}
    </View> : null}
    {data?.agents.length ? <View style={{ gap: 10 }}>
      <Tools calls={data.agents} children />
      <Button compact label={t("subagents")} icon="ArrowUpRight" onPress={() => {
        layout.open({ panelId: "subagents", params: { agentId: id } }, { placement: { type: "explorer" } });
        layout.explorer.show();
      }} />
    </View> : null}
    {data?.replies.length ? <View style={{ gap: 8 }}>
      <AnswerCard entries={showAnswers ? data.replies : data.replies.slice(0, 2)} />
      {data.replies.length > 2 ? <Button compact label={t(showAnswers ? "hide" : "details")}
        onPress={() => setShowAnswers(!showAnswers)} /> : null}
    </View> : null}
    {data?.tools.length ? <Tools calls={data.tools} /> : null}
    {data?.older ? <Button label={t("tail")} icon="History" onPress={query.older} /> : null}
  </ScrollView>;
}

function TaskPanel(props: PluginAgentPanelProps) {
  const { t } = useMessages();
  const provider = useAgent(props.params.agentId, agent => agent.provider);
  return <ConsoleTheme.Provider value={props.theme}>
    <View style={{ ...ui.grow, backgroundColor: props.theme.colors.surface0, padding: props.layout.compact ? 12 : 16 }}>
      {!provider ? <Pending /> : provider !== "codex" ? <Notice>{t("wrongProvider")}</Notice> :
        <Activity key={props.params.agentId} {...props} />}
    </View>
  </ConsoleTheme.Provider>;
}

function useAttention(host: string, workspace?: string) {
  const paseo = usePaseo();
  const candidates = useAgents({
    hosts: [host], orderBy: ["lastActivityAt", "desc"],
    where: a => a.provider === "codex" && (!workspace || a.workspaceId === workspace) &&
      a.attentionReason === "permission" && a.requiresAttention,
  });
  const queries = useQueries({ queries: candidates.map(a => ({
    queryKey: key(host, a.id), queryFn: () => readQuestions(paseo, a.id),
    staleTime: 1500, gcTime: 0, retry: 1, refetchInterval: 30_000,
  })) });
  const ids = candidates.filter((_, index) => queries[index]?.data?.length);
  const count = queries.reduce((sum, query) => sum + (query.data?.reduce((n, request) => n + request.questions.length, 0) ?? 0), 0);
  return { count, ids, loading: queries.some(q => q.isPending), errors: queries.filter(q => q.isError) };
}

function PendingBadge({ host, workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const { t } = useMessages();
  const { count } = useAttention(host.id, workspaceId);
  return count ? <WorkspaceRowBadge tone="warning" icon="CircleHelp" label={t("pending", { count })} /> : null;
}

function SessionInbox({ agentId, screen }: { agentId: string; screen: PluginScreenProps }) {
  const { t } = useMessages();
  const { c, base } = useTheme();
  const label = useAgent(agentId, a => a.title);
  const pending = usePending(screen.host.id, agentId);
  return <View style={{ gap: 9 }}>
    <View style={ui.row}>
      <Text numberOfLines={2} style={{ ...ui.grow, fontSize: base, fontWeight: "600", color: c.foreground }}>
        {label || t("unnamed", { suffix: agentId.slice(-8) })}
      </Text>
      {screen.navigation ? <Button compact label={t("original")} icon="ArrowUpRight"
        onPress={() => screen.navigation?.openAgent({ agentId, serverId: screen.host.id })} /> : null}
    </View>
    <PendingForms pending={pending} agentId={agentId} />
  </View>;
}

function Inbox(props: PluginScreenProps) {
  const { ids, errors, loading } = useAttention(props.host.id);
  const { t } = useMessages();
  return <ConsoleTheme.Provider value={props.theme}>
    <ScrollView style={{ ...ui.grow, backgroundColor: props.theme.colors.surface0 }} keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ alignSelf: "center", width: "100%", maxWidth: 760, padding: props.layout.compact ? 12 : 22, gap: 18 }}>
      {errors.length ? <Button label={t("retry")} onPress={() => errors.forEach(query => void query.refetch())} /> : null}
      {!ids.length && !errors.length ? loading ? <Pending /> : <Notice icon="CircleCheck">{t("noQuestion")}</Notice> : null}
      {ids.map(agent => <SessionInbox screen={props} agentId={agent.id} key={agent.key} />)}
    </ScrollView>
  </ConsoleTheme.Provider>;
}

export function registerTimeline(client: PluginClientContext): () => void {
  const title = messages.message("title");
  const questions = messages.message("questions");
  const openTasks = (agentId: string, workspaceId: string) => {
    const layout = client.workspaceLayout(workspaceId);
    layout.open({ panelId, params: { agentId } }, { placement: { type: "explorer" } });
    layout.explorer.show();
  };
  const dispose = [
    client.addComposerPillItem({ id: "task-progress", title, Component: TaskPill }),
    client.addAgentPanel({ id: panelId, title, icon: "ListChecks", locations: ["workspace", "explorer"], Component: TaskPanel }),
    client.addScreen({ id: screenId, title: questions, Component: Inbox }),
    client.addWorkspaceRowBadgeItem({ id: "codex-pending-questions", title: questions, icon: "CircleHelp", Component: PendingBadge }),
    client.addCommandCenterItem({ id: panelId, title, icon: "ListChecks", context: "agent",
      onSelect: ({ agent, workspace }) => openTasks(agent.id, workspace.id) }),
    client.addSlashCommand({ name: "codex-tasks", description: messages.message("summary"), argumentHint: "", context: "agent",
      onSubmit: ({ agent, workspace }) => openTasks(agent.id, workspace.id) }),
    client.addCommandCenterItem({ id: screenId, title: questions, icon: "CircleHelp", context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId }) }),
    client.addTimelineRenderer({ kind: routeKind, version: 1, schema: routeSchema, Component: RouteItem }),
    client.addTimelineRenderer({ kind: questionKind, version: 1, schema: answersSchema, Component: AnswerItem }),
    client.addTimelineRenderer({ kind: retryKind, version: 1, schema: retrySchema, Component: RetryItem }),
    client.addTimelineTransformer({ id: "codex-receipts", query: { itemType: "tool_call" },
      transform: ({ item, phase }) => transformTool(item, phase) }),
  ];
  return () => dispose.forEach(remove => void remove());
}
