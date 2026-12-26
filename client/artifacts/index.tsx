import { defineAttachmentSource } from "@getpaseo/plugin";
import {
  useAgent, useComposers, useRpc, useTranslation, useWorkspaceLayout,
  type PluginAgentPanelProps, type PluginSurfaceProps, type PluginComposerPillItemProps, type PluginComposerPillPopoverProps,
} from "@getpaseo/plugin/client";
import { ComposerPill, copyText, Icon, Markdown, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import { activity, listFiles, previewFile, reference, resolveExcerpt, searchFiles, selectedLocator, sourceId,
  withExcerpt, type Artifact } from "../../shared/artifacts.ts";
import { agentMessages } from "../agentMessages.ts";
import { useFormat } from "../format.ts";
import { useLastResult } from "../data.ts";
import { Button, ConsoleTheme, Notice, ui, Pending, useTheme } from "../ui.tsx";

export const attachments = defineAttachmentSource({
  id: sourceId,
  icon: "Files",
  search: searchFiles,
  title: agentMessages.message("art.source"),
  pickerTitle: agentMessages.message("art.picker"),
  searchPlaceholder: agentMessages.message("art.search"),
});

type Context = {
  host: string;
  workspaceId: string;
  agentId: string;
  navigation?: PluginSurfaceProps["navigation"];
};

function useReferences(agentId: string, workspaceId: string) {
  const [composer] = useComposers({ agentId });
  const items = composer?.attachments?.flatMap(({ sourceId: source, item }) => {
    if (source !== sourceId) return [];
    const locator = selectedLocator(item);
    return locator?.workspaceId === workspaceId ? [{ item, locator }] : [];
  }) ?? [];
  return { composer, items };
}

function References({ agentId, workspaceId, close, theme, layout }: PluginComposerPillPopoverProps) {
  const { t } = useTranslation(agentMessages);
  const { composer, items } = useReferences(agentId, workspaceId);
  const read = useRpc(resolveExcerpt);
  const toast = useToast();
  const [busy, setBusy] = useState("");
  const c = theme.colors;
  return <ConsoleTheme.Provider value={theme}>
    <ScrollView style={{ width: layout.compact ? "100%" : 328, maxHeight: 360 }} contentContainerStyle={{ gap: 12, padding: 12 }}>
      {items.map(({ item, locator }) => <View key={item.id} style={{ gap: 6 }}>
        <Text style={{ fontSize: theme.fontSize?.sm ?? 12, color: c.foreground }}>{locator.path}</Text>
        <Button compact label={t(locator.kind === "report" ? "art.attachReport" : "art.attachText")}
          icon="Paperclip" busy={busy === item.id} disabled={!!busy} onPress={async () => {
            if (!composer || busy) return;
            setBusy(item.id);
            try {
              const { text } = await read({ ...locator, destination: agentId });
              if (text === undefined || !composer.attachments.some(a => a.item.id === item.id && a.sourceId === sourceId)) {
                toast.error(t("art.expired"));
                return;
              }
              composer.addAttachment({ sourceId, item: withExcerpt(item, text) });
              composer.removeAttachment({ sourceId, itemId: item.id });
              toast.show(t("art.attachOk"));
              if (items.length === 1) close();
            } catch { toast.error(t("art.insertFailed")); }
            finally { setBusy(""); }
          }}/>
      </View>)}
    </ScrollView>
  </ConsoleTheme.Provider>;
}

export function ExcerptPill({ agentId, workspaceId, openPopover }: PluginComposerPillItemProps) {
  const { t } = useTranslation(agentMessages);
  const { items } = useReferences(agentId, workspaceId);
  const provider = useAgent(agentId, a => a.provider);
  if (provider !== "codex" || !items.length) return null;
  return <ComposerPill icon="Paperclip" label={t("art.attachText")} title={t("art.addExcerpts")}
    onPress={() => openPopover(References)} />;
}

function useCopy() {
  const { t } = useTranslation(agentMessages);
  const toast = useToast();
  return (text: string) => copyText(text).then(
    () => toast.show(t("art.copied")),
    () => toast.error(t("art.copyFailed")),
  );
}

function Preview({ file, context }: { file: Artifact; context: Context }) {
  const { t } = useTranslation(agentMessages);
  const { c, small } = useTheme();
  const copy = useCopy();
  const toast = useToast();
  const read = useRpc(previewFile);
  const [source, setSource] = useState(false);
  const [imageError, setImageError] = useState(false);
  const [composer] = useComposers({ agentId: context.agentId });
  const layout = useWorkspaceLayout(context.workspaceId);
  const { data, isPending } = useQuery({
    queryKey: ["codex-console", context.host, "preview", file.key],
    queryFn: () => read({ agentId: file.agentId, workspaceId: file.workspaceId, key: file.key }),
    retry: false,
    gcTime: 0,
  });
  function reveal() {
    try {
      layout.open({ panelId: "paseo/files", params: { reveal: file.path } }, { placement: { type: "explorer" } });
      layout.explorer.show();
      context.navigation?.openWorkspace({ workspaceId: context.workspaceId, serverId: context.host });
    } catch {
      toast.error(t("files.failed"));
    }
  }
  function attach(content?: string) {
    if (!composer || file.workspaceId !== context.workspaceId) return;
    try {
      const item = reference(file);
      composer.addAttachment({ sourceId, item: content === undefined ? item : withExcerpt(item, content) });
      toast.show(t("art.attachOk"));
      void composer.focus().catch(() => undefined);
    } catch {
      toast.error(t("art.insertFailed"));
    }
  }
  if (isPending) return <Pending />;
  if (!data || data.kind === "unavailable") return <Notice warning>{t("art.expired")}</Notice>;
  const markdown = file.kind === "markdown" && data.kind === "text";
  return <View style={{ gap: 10, padding: 10, borderRadius: 9, backgroundColor: c.surface1 }}>
    <View style={ui.wrap}>
      <Button compact icon="FolderOpen" label={t("art.open")} onPress={reveal} />
      <Button compact icon="Copy" label={t("art.copyPath")} onPress={() => void copy(file.path)} />
      {data.kind === "text" ? <Button compact icon="Copy" label={t("art.copyContent")} onPress={() => void copy(data.text)} /> : null}
      {composer ? <Button compact icon="Paperclip" label={t("art.attach")} onPress={() => attach()} /> : null}
      {composer && data.kind === "text" ? <>
        <Button compact primary icon="Paperclip" label={t("art.attachText")} onPress={() => attach(data.text)} />
        <Button compact icon="CornerLeftUp" label={t("art.insertText")} onPress={() => {
          try {
            composer.insertText("\n" + withExcerpt(reference(file), data.text).text + "\n");
            void composer.focus().catch(() => undefined);
          } catch { toast.error(t("art.insertFailed")); }
        }} />
      </> : null}
      {markdown ? <Button compact label={t(source ? "art.rendered" : "art.raw")} onPress={() => setSource(!source)} /> : null}
    </View>
    {data.kind === "text" && data.text.length + file.path.length + 4 > 16_000 ?
      <Notice>{t("art.clipped")}</Notice> : null}
    {data.kind === "image" ? imageError ? <Notice warning>{t("art.invalidImage")}</Notice> :
      <Image accessibilityLabel={file.path} source={{ uri: data.uri }} resizeMode="contain"
        onError={() => setImageError(true)} style={{ width: "100%", height: 260 }} /> :
      <ScrollView style={{ maxHeight: 420 }} nestedScrollEnabled>
        {markdown && !source ?
          <Markdown>{data.text.replace(/[!<]/g, char => char === "!" ? "&#33;" : "&lt;")}</Markdown> :
          <Text selectable style={{ color: c.foreground, fontSize: small, lineHeight: small + 6, fontFamily: "monospace" }}>{data.text}</Text>}
      </ScrollView>}
  </View>;
}

export function FileBrowser({ context, panel }: { context: Context; panel?: PluginAgentPanelProps }) {
  const { t, locale } = useTranslation(agentMessages);
  const { c, small, base } = useTheme();
  const { stamp } = useFormat();
  const { host, agentId, workspaceId } = context;
  const [kind, setKind] = useState<"all" | Artifact["kind"]>("all");
  const [scope, setScope] = useState<"session" | "workspace">("session");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string>();
  const list = useRpc(listFiles);
  const { data:result, refetch, isFetching, isError } = useQuery({
    queryKey: ["codex-console", host, "files", workspaceId, agentId, scope],
    queryFn: () => list({ workspaceId, agentId, scope }),
    retry: false,
    staleTime: 15_000,
  });
  const { data,params:shownScope,retained }=useLastResult(JSON.stringify([host,workspaceId,agentId]),result,scope);
  const query = search.toLowerCase().trim();
  const files = data?.files.filter(file => file.workspaceId === workspaceId && file.path.toLowerCase().includes(query)) ?? [];
  const matches = files.filter(file => kind === "all" || kind === file.kind);
  if (!panel && !data?.files.length) return null;
  return <View style={{ gap: 10 }}>
    <View style={{ ...ui.wrap, justifyContent: "space-between" }}>
      {panel ? <View style={ui.wrap}>
        {(["session", "workspace"] as const).map(value =>
          <Button key={value} compact selected={value === shownScope} busy={retained && isFetching && value===scope}
            label={t(value === "session" ? "art.session" : "art.workspace")}
            onPress={() => setScope(value)} />)}
      </View> : <Text style={{ color: c.foreground, fontSize: base, fontWeight: "600" }}>{t("artifacts")}</Text>}
      <Button compact icon="RefreshCw" label={t("art.refresh")} busy={isFetching&&!retained} onPress={() => void refetch()} />
    </View>
    {panel || files.length > 5 || search ? <View style={{ ...ui.row, paddingHorizontal: 10, borderWidth: 1, borderColor: c.border, borderRadius: 8 }}>
      <Icon name="Search" size={14} color={c.foregroundMuted} />
      <TextInput value={search} onChangeText={setSearch} accessibilityLabel={t("art.search")} placeholder={t("art.search")}
        autoCapitalize="none" autoCorrect={false} placeholderTextColor={c.foregroundMuted} style={{ ...ui.grow, minHeight: 32, color: c.foreground, fontSize: small }} />
    </View> : null}
    {panel || kind !== "all" || files.length > 5 ? <View style={ui.wrap}>
      {(["all", "markdown", "code", "image"] as const).map(type => {
        const count = type === "all" ? files.length : files.filter(f => f.kind === type).length;
        if (!count && kind !== type && type !== "all") return null;
        return <Button compact key={type} label={t(`art.${type}`) + " · " + count.toLocaleString(locale)} selected={type === kind}
          onPress={() => { setKind(type); setSelected(undefined); }} />;
      })}
    </View> : null}
    {isError ? <Notice warning>{t("art.retry")}</Notice> : !data ? <Pending /> :
      !matches.length ? <Notice>{t(query || kind !== "all" ? "files.noMatch" : "art.missing")}</Notice> : null}
    {data?.partial ? <Notice>{t("art.partial")}</Notice> : null}
    {matches.map(file => <View key={file.key} style={{ gap: 7 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={t("art.preview", { path: file.path })}
        accessibilityState={{ expanded: selected === file.key }} onPress={() => setSelected(selected === file.key ? undefined : file.key)}
        style={{ ...ui.row, paddingVertical: 8, borderTopWidth: 1, borderColor: c.border }}>
        <Icon name={file.kind === "image" ? "Image" : file.kind === "markdown" ? "FileText" : "FileCode"} size={16} color={c.foregroundMuted} />
        <View style={{ ...ui.grow, gap: 3 }}>
          <Text style={{ color: c.foreground, fontSize: base }}>{file.path}</Text>
          <Text style={{ ...ui.num, fontSize: small, color: c.foregroundMuted }}>
            {[stamp(file.at), file.bytes < 1024 ? t("art.bytes", { n: file.bytes.toLocaleString(locale) }) :
              t("art.kib", { n: (file.bytes / 1024).toLocaleString(locale, { maximumFractionDigits: 1 }) }),
              file.agentId !== agentId ? t("art.owner", { id: file.agentId.slice(-6) }) : null].filter(Boolean).join(" · ")}
          </Text>
        </View>
        <Icon name={selected === file.key ? "ChevronUp" : "ChevronDown"} size={14} color={c.foregroundMuted} />
      </Pressable>
      {selected === file.key ? <Preview file={file} context={context} /> : null}
    </View>)}
  </View>;
}

export function SubagentActivity({ context, parent, childThread }: { context: Context; parent: string; childThread?: string }) {
  const { t } = useTranslation(agentMessages);
  const { c, small, base } = useTheme();
  const { stamp } = useFormat();
  const toast = useToast();
  const copy = useCopy();
  const read = useRpc(activity);
  const [composer] = useComposers({ agentId: parent });
  const [expanded, setExpanded] = useState(false);
  const { workspaceId, agentId, host } = context;
  const parentWorkspace = useAgent(parent, item => item.workspaceId);
  const [statusFilter, setStatusFilter] = useState<"all" | "running" | "completed" | "failed" | "canceled">("all");
  const [search, setSearch] = useState("");
  const [follow, setFollow] = useState(true);
  const scroll = useRef<import("react-native").ScrollView>(null);
  const { data, isPending, isFetching, refetch } = useQuery({
    queryKey: ["codex-console", host, "report", workspaceId, agentId, childThread],
    queryFn: () => read({ agentId, workspaceId, childThread }),
    retry: false, gcTime: 0, refetchInterval: expanded && follow ? 5000 : 30_000,
  });
  if (isPending) return <Pending />;
  const report = data?.report;
  const log = data?.entries.map(event => ({
    ...event, label: t(`art.${event.status}`),
  })) ?? [];
  const needle = search.trim().toLowerCase();
  const matching = log.filter(event => !needle || event.tool.toLowerCase().includes(needle));
  const filtered = matching.filter(event => statusFilter === "all" || statusFilter === event.status);
  const show = expanded ? filtered.slice().reverse() : log.slice(0, 5);
  const canSend = parentWorkspace === workspaceId && !!composer;
  const reportName = t("art.reportOwner", { id: (childThread ?? agentId).slice(-8) });
  function attachReport() {
    if (!composer || !report || !canSend) return;
    const item = reference({ workspaceId, agentId, key: "report:" + (childThread ?? agentId),
      path: reportName + ".md", kind: "report" });
    try {
      composer.addAttachment({ sourceId, item: withExcerpt(item, report) });
      toast.show(t("art.attachOk"));
      void composer.focus().catch(() => undefined);
    } catch { toast.error(t("art.insertFailed")); }
  }
  function insert() {
    if (!canSend || !composer || !report) return;
    try {
      composer.insertText("\n" + report + "\n");
      toast.show(t("art.inserted"));
      void composer.focus().catch(() => undefined);
    } catch {
      toast.error(t("art.insertFailed"));
    }
  }
  return <View style={{ ...ui.panel, borderColor: c.border, backgroundColor: c.surface1 }}>
    <View style={{ ...ui.wrap, justifyContent: "space-between" }}>
      <Text style={{ color: c.foreground, fontSize: base, fontWeight: "600" }}>{t("art.logs")}</Text>
      <Button compact icon="RefreshCw" label={t("art.refresh")} busy={isFetching} onPress={() => void refetch()} />
    </View>
    {!data ? <Notice warning>{t("list.failed")}</Notice> :
      !report && !log.length ? <Notice>{t("art.none")}</Notice> : null}
    {data?.partial ? <Notice>{t("art.logPartial")}</Notice> : null}
    {report ? <>
      <Text style={{ color: c.foregroundMuted, fontSize: small }}>{t("art.report")}</Text>
      <ScrollView nestedScrollEnabled style={{ maxHeight: 240 }}>
        <Text selectable style={{ color: c.foreground, fontSize: small, lineHeight: small + 6 }}>{report}</Text>
      </ScrollView>
      <View style={ui.wrap}>
        <Button compact label={t("art.copyContent")} icon="Copy" onPress={() => void copy(report)} />
        {canSend ? <>
          <Button compact label={t("art.insert")} icon="CornerLeftUp" onPress={insert} />
          <Button compact label={t("art.attachReport")} icon="Paperclip" onPress={attachReport} />
        </> : null}
      </View>
    </> : null}
    {expanded && log.length ? <>
      <TextInput value={search} onChangeText={setSearch} accessibilityLabel={t("art.filterLog")} placeholder={t("art.filterLog")}
        autoCapitalize="none" autoCorrect={false} placeholderTextColor={c.foregroundMuted}
        style={{ paddingHorizontal: 9, color: c.foreground, minHeight: 34, fontSize: small, borderWidth: 1, borderColor: c.border, borderRadius: 8 }} />
      <View style={ui.wrap}>
        {(["all", "running", "completed", "failed", "canceled"] as const).map(status => {
          const n = status === "all" ? matching.length : matching.filter(e => e.status === status).length;
          if (!n && statusFilter !== status && status !== "all") return null;
          return <Button key={status} compact selected={statusFilter === status} label={t(`art.${status}`) + " · " + n}
            onPress={() => setStatusFilter(status)} />;
        })}
        <Button compact icon="ArrowDown" selected={follow} label={t("art.follow")} onPress={() => {
          if (!follow) scroll.current?.scrollToEnd();
          setFollow(!follow);
        }} />
      </View>
      {!filtered.length ? <Notice>{t("art.noLogs")}</Notice> : null}
    </> : null}
    {show.length ? <ScrollView ref={scroll} nestedScrollEnabled style={{ maxHeight: 320 }} contentContainerStyle={{ gap: 7 }}
      onContentSizeChange={() => { if (follow && expanded) scroll.current?.scrollToEnd({ animated: false }); }}>
      {show.map(({ at, tool, label, status }, index) =>
      <View key={index} style={ui.row}>
        <Text style={{ ...ui.num, color: c.foregroundMuted, fontSize: small }}>{stamp(at)}</Text>
        <Text style={{ ...ui.grow, color: c.foreground, fontSize: small }}>{tool}</Text>
        <Text style={{ color: status === "failed" ? c.statusDanger : c.foregroundMuted, fontSize: small }}>{label}</Text>
      </View>)}
    </ScrollView> : null}
    {log.length ? <View style={ui.wrap}>
      <Button compact icon="Copy" label={t("art.copyLog")} onPress={() =>
        void copy(log.map(item => [stamp(item.at), item.tool, item.label].join(" · ")).join("\n"))} />
      {report ? <Button compact icon="Copy" label={t("art.copyAll")} onPress={() =>
        void copy([reportName, ...log.slice().reverse().map(item => [stamp(item.at), item.tool, item.label].join(" · ")),
          "", t("art.report"), report].join("\n"))} /> : null}
      {log.length > 1 || expanded ? <Button compact label={expanded ? t("art.less") : t("art.more", { count: log.length })}
        onPress={() => setExpanded(!expanded)} /> : null}
    </View> : null}
  </View>;
}
