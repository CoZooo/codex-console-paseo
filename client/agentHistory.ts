import type { SessionStat } from "../shared/types.ts";

type Owner = { id: string; threadId?: string; title: string; workspaceId: string | null };
export type Recorded = { session: SessionStat; parent?: Owner };

export function recordedChildren(sessions: SessionStat[], roster: Owner[], live: Set<string>, parentThread?: string) {
  const parents = new Map<string, Owner | undefined>();
  const seen = new Set<string>();
  for (const owner of roster) {
    if (!owner.threadId) continue;
    if (live.has(owner.id)) seen.add(owner.threadId);
    // 同一线程可能在多个工作区打开。只有唯一的父会话可以作为报告和跳转的目标。
    if (parents.has(owner.threadId) && parents.get(owner.threadId)?.id !== owner.id) {
      parents.set(owner.threadId, undefined);
    } else {
      parents.set(owner.threadId, owner);
    }
  }
  const rows: Recorded[] = [];
  for (const session of sessions) {
    const { parentId, threadId } = session;
    if (!parentId || parentId === threadId || (parentThread && parentThread !== parentId) || seen.has(threadId)) continue;
    seen.add(threadId);
    rows.push({ session, parent: parents.get(parentId) });
  }
  return rows;
}
