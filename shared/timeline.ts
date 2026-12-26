import { z } from "zod";

export const routeKind = "codex-account-change";
export const questionKind = "codex-question-answers";
export const retryKind = "codex-connection-restored";

const owner = z.string().regex(/^[a-f0-9]{64}$/);
export const routeSchema = z.object({
  from: owner.optional(),
  to: owner.optional(),
  reason: z.enum(["changed", "fixed", "auto", "cooldown", "loginFailed", "retry"]),
});
export type Route = z.infer<typeof routeSchema>;

export const answersSchema = z.object({
  entries: z.array(z.object({
    question: z.string().min(1),
    header: z.string(),
    answers: z.array(z.string()).min(1),
  })).min(1),
});
export type Answers = z.infer<typeof answersSchema>;
export const retrySchema = z.object({ details: z.string() });
