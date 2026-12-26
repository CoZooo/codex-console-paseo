import type { AgentPermissionRequest, AgentTaskItem, AgentTimelineItem, ToolCallTimelineItem } from "@getpaseo/protocol/agent-types";
import { z } from "zod";
import { questionKind, retryKind, type Answers } from "../../shared/timeline.ts";

const question = z.object({
  id: z.string().trim().min(1),
  header: z.string().trim().min(1),
  question: z.string().trim().min(1),
  options: z.array(z.object({ label: z.string().min(1), description: z.string().optional() })).default([]),
  isOther: z.boolean().optional(),
  multiSelect: z.boolean().optional(),
  isSecret: z.literal(false).optional(),
});
const prompts = z.array(question).min(1).max(20);
export type Prompt = z.output<typeof question>;
export type Pending = { id: string; async: boolean; questions: Prompt[] };
const isQuestion = (name: string) => name === "request_user_input" || name === "request_user_input_async";

export function pendingQuestions(requests: readonly AgentPermissionRequest[]): Pending[] {
  return requests.flatMap(request => {
    if (request.provider !== "codex" || request.kind !== "question" || request.mcp || !isQuestion(request.name)) return [];
    const parsed = prompts.safeParse(request.input?.questions);
    if (!parsed.success) return [];
    const questions = parsed.data;
    const async = request.name === "request_user_input_async";
    const names = questions.map(q => async ? q.id : q.header);
    if (new Set(names).size !== names.length || new Set(questions.map(q => q.id)).size !== questions.length ||
      names.some(name => ["constructor", "prototype", "__proto__"].includes(name))) return [];
    return [{ id: request.id, async, questions }];
  });
}

export function prepareAnswers(request: Pending, answers: Record<string, string[]>) {
  const result = new Map<string, string>();
  for (const q of request.questions) {
    const values = Object.hasOwn(answers, q.id) ? answers[q.id] : undefined;
    if (!values?.length || (!q.multiSelect && values.length > 1)) return;
    for (const value of values) {
      if (!value.trim() || (q.multiSelect && value.includes(","))) return;
      if (q.options.length && !q.isOther && !q.options.some(o => o.label === value)) return;
    }
    result.set(request.async ? q.id : q.header, values.map(value => value.trim()).join(", "));
  }
  return Object.fromEntries(result);
}

export function answered(item: ToolCallTimelineItem): Answers | undefined {
  if (!isQuestion(item.name) || item.status !== "completed" || item.mcp || item.agentMessage ||
    item.detail.type !== "plain_text" || item.detail.icon !== "brain") return;
  const meta = z.object({ questions: prompts, answers: z.record(z.string(), z.array(z.string().min(1)).min(1)) })
    .safeParse(item.metadata);
  if (!meta.success) return;
  const { questions, answers } = meta.data;
  if (questions.some(q => !Object.hasOwn(answers, q.id))) return;
  return { entries: questions.map(q => ({ question: q.question, header: q.header, answers: answers[q.id] })) };
}

export function transformTool(item: ToolCallTimelineItem, phase: "streaming" | "complete") {
  if (phase !== "complete" || item.status !== "completed" || item.mcp || item.agentMessage) return;
  if (item.name === "codex_retry" && item.metadata?.synthetic === true && item.metadata.source === "codex_stream_retry" &&
      item.detail.type === "plain_text" && !item.detail.text) {
    return { items: [{ type: "plugin" as const, kind: retryKind, version: 1, data: { details: "" } }] };
  }
  const data = answered(item);
  if (!data || JSON.stringify(data).length > 15_000) return;
  return { items: [{ type: "plugin" as const, kind: questionKind, version: 1, data }] };
}

export type Tool = {
  id: string; name: string; type: ToolCallTimelineItem["detail"]["type"];
  status: ToolCallTimelineItem["status"]; title?: string; child?: string; steps?: number;
};

function summarize(item: ToolCallTimelineItem): Tool {
  const d = item.detail;
  const type = d.type;
  const base = { id: item.callId, name: item.name, type, status: item.status };
  if (d.type === "sub_agent") {
    return { ...base, title: d.subAgentType ?? d.description?.slice(0, 180), child: d.childSessionId, steps: d.actions?.length };
  }
  if (d.type === "read" || d.type === "edit" || d.type === "write") {
    return { ...base, title: d.filePath.split(/[/\\]/).pop() };
  }
  return base;
}

type Entry = { provider: string; item: AgentTimelineItem; turnId?: string; seqEnd: number };

export function projectTasks(entries: readonly Entry[]) {
  const calls = new Map<string, ToolCallTimelineItem>();
  let steps: AgentTaskItem[] = [];
  let plan: string | undefined;
  let updates = 0;
  for (const { item, provider } of entries) {
    if (provider !== "codex") continue;
    if (item.type === "todo") {
      steps = item.items;
      updates++;
    } else if (item.type === "tool_call") {
      if (item.detail.type === "plan" && item.status === "completed") plan = item.detail.text;
      calls.delete(item.callId);
      calls.set(item.callId, item);
    }
  }
  const tools: Tool[] = [];
  const agents: Tool[] = [];
  const replies: Answers["entries"] = [];
  for (const item of [...calls.values()].reverse()) {
    if (isQuestion(item.name)) {
      const response = answered(item);
      if (response) replies.push(...response.entries);
    } else if (item.detail.type === "sub_agent") agents.push(summarize(item));
    else if (item.detail.type !== "plan" && !item.agentMessage) tools.push(summarize(item));
  }
  return { steps, updates, plan, agents, replies, tools };
}
