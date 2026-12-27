import type { Account, Dashboard, QuotaWindow } from "../shared/types.ts";
import { earlyReset, type ResetHint } from "../shared/resets.ts";
import { quotaWindows } from "../shared/quota.ts";
export function remaining(period: QuotaWindow, now: number) {
  if (period.resetAt && period.resetAt <= now) return null;
  return Math.max(0, Math.min(100, 100 - period.used));
}

export function displayed(data?: Dashboard) {
  if (!data?.shownId || (data.displayId && data.displayId !== data.shownId)) return;
  return data.accounts.find(a => a.id === data.shownId);
}

export function quotaMeter(account: Account | undefined, minutes: number, now: number, hint?: ResetHint) {
  const period = account && quotaWindows(account.plan, account.windows).reduce<QuotaWindow | undefined>((previous, next) =>
    next.minutes === minutes && (!next.resetAt || next.resetAt > now) && (!previous || next.used > previous.used) ? next : previous, undefined);
  return { ...windowMeter(period, minutes, now, account?.kind === "chatgpt" ? hint : undefined), minutes };
}

export function quotaMeters(account: Account | undefined, now: number, hint?: ResetHint) {
  if (!account) return [];
  const durations = new Set(account.windows.map(w => w.minutes));
  return [...durations].sort((a,b) => a-b).map(minutes => quotaMeter(account, minutes, now, hint))
    .filter(meter => meter.value !== null);
}

export function windowMeter(period: QuotaWindow | undefined, minutes: number, now: number, hint?: ResetHint) {
  const value = period ? remaining(period, now) : null;
  const tone = value === null ? "neutral" : value >= 50 ? "accent" : value >= 20 ? "warning" : "danger";
  const delta = period?.resetAt ? period.resetAt - now : null;
  const target = earlyReset(period, hint, now);
  // 提前重置只缩短进度参考区间，保留账号返回的重置时间和实际余量。
  const start = (period?.resetAt ?? 0) - minutes * 60_000;
  const end = target ?? period?.resetAt;
  const marker = end && end > now && minutes > 0 && value !== null && end > start ? Math.min(1, (end - now) / (end - start)) : undefined;
  const difference = marker == null || value == null ? 0 : marker - value / 100;
  const ahead = difference > 0.02 + 1e-9 ? Math.round(difference * 100) : 0;
  return { value, tone, delta, marker, ahead, target };
}

export type Meter = ReturnType<typeof quotaMeter>;

export function fitsCaption(reset: string, pace: string, width: number) {
  return Array.from(reset + pace).reduce((w, ch) => w + (ch.charCodeAt(0) > 255 ? 11 : 11 * 0.56), 6) <= width;
}
