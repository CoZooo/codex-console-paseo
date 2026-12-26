import { defineRpc, PluginAttachmentSearchPayloadSchema, type PluginAttachmentItem } from "@getpaseo/plugin";
import { z } from "zod";

const id = z.string().min(1).max(256);
const target = z.object({ agentId: id, workspaceId: id });
const file = z.object({
  key: id,
  path: z.string(),
  agentId: id,
  workspaceId: id,
  kind: z.enum(["markdown", "image", "code"]),
  at: z.number(),
  bytes: z.number(),
});
export type Artifact = z.infer<typeof file>;

export const listFiles = defineRpc({
  name: "artifacts.list",
  input: target.extend({ scope: z.enum(["session", "workspace"]) }),
  output: z.object({ files: z.array(file), partial: z.boolean() }),
});
export const previewFile = defineRpc({
  name: "artifacts.preview",
  input: target.extend({ key: id }),
  output: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("image"), uri: z.string() }),
    z.object({ kind: z.literal("text"), text: z.string() }),
    z.object({ kind: z.literal("unavailable") }),
  ]),
});
export const activity = defineRpc({
  name: "artifacts.activity",
  input: target.extend({ childThread: id.optional() }),
  output: z.object({
    entries: z.array(z.object({ at: z.number(), tool: z.string(), status: z.enum(["completed", "running", "failed", "canceled"]) })),
    report: z.string().optional(), partial: z.boolean(),
  }),
});
export const sourceId = "codex-artifacts";
export const searchFiles = defineRpc({
  name: "artifacts.search",
  input: z.object({ query: z.string().max(512) }),
  output: PluginAttachmentSearchPayloadSchema,
});

const locator = target.extend({ key: id, path: z.string().min(1).max(1024), kind: z.enum(["code", "markdown", "report"]) });
export type Locator = z.infer<typeof locator>;
export const resolveExcerpt = defineRpc({
  name: "artifacts.excerpt",
  input: locator.extend({ destination: id }),
  output: z.object({ text: z.string().optional() }),
});

export function selectedLocator(item: PluginAttachmentItem): Locator | undefined {
  if (item.resourceType !== "artifact" || item.text.length > 4096) return;
  try {
    const parsed = locator.safeParse(JSON.parse(item.text));
    if (parsed.success && parsed.data.key === item.id) return parsed.data;
  } catch { return; }
}

export function withExcerpt(item: PluginAttachmentItem, content: string): PluginAttachmentItem {
  const head = "[" + (item.subtitle ?? item.title) + "]\n\n";
  const budget = 16_000 - head.length;
  const text = content.length <= budget ? content : content.slice(0, budget - 5).replace(/[\ud800-\udbff]$/, "") + "\n\n[…]";
  return { ...item, id: "excerpt:" + item.id, text: head + text };
}

export function reference(file: Pick<Artifact, "workspaceId" | "agentId" | "key" | "path"> & { kind: Artifact["kind"] | "report" }): PluginAttachmentItem {
  const name = file.path.split("/").at(-1)!;
  const url = "codex-artifact://workspace/" + [file.workspaceId, file.agentId, ...file.path.split("/")].map(encodeURIComponent).join("/");
  const { workspaceId, agentId, key, kind, path } = file;
  return {
    id: file.key, identifier: name, title: name, subtitle: file.path,
    url, text: JSON.stringify({ workspaceId, agentId, key, kind, path }), resourceType: "artifact",
  };
}
