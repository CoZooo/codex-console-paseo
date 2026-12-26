import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { ResetEvent } from "../shared/resets.ts";
import en from "./locales/resetCalendar/en.json";
import zhCN from "./locales/resetCalendar/zh-CN.json";
import { ui, useTheme } from "./ui.tsx";

const labels = defineTranslations({ resources: { en, "zh-CN": zhCN } });
const kinds = ["none", "regular", "banked", "both"] as const;

// 夏令时切换时，相邻两个本地零点不一定相隔 24 小时。
function day(at: number, offset = 0) {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset).getTime();
}

function mark(events: ResetEvent[], now: number) {
  const days = new Map<number, number>();
  for (const event of events) {
    const value = event.kind === "regular" ? 1 : event.kind === "banked" && event.confirmed ? 2 : 0;
    if (!value || event.at > now) continue;
    const date = day(event.at);
    days.set(date, (days.get(date) ?? 0) | value);
  }
  return days;
}

export function ResetCalendar({ events, now, selected, onSelect }: {
  events: ResetEvent[]; now: number; selected: number | null; onSelect: (day: number | null) => void;
}) {
  const { t, locale } = useTranslation(labels);
  const { c, tiny, small, base } = useTheme();
  const [width, setWidth] = useState(0);
  const [offset, setOffset] = useState(0);
  const [hover, setHover] = useState<number>();
  const days = mark(events, now);
  if (!days.size) return null;

  const columns = Math.max(7, Math.min(26, Math.floor(width / 24)));
  const monday = day(now, -((new Date(now).getDay() + 6) % 7));
  const first = day(monday, (1 - columns - offset) * 7);
  const last = Math.min(day(now), day(first, columns * 7 - 1));
  const date = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", year: "numeric" });
  const month = new Intl.DateTimeFormat(locale, { month: "short" });
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "narrow" });
  const caption = { ...ui.num, fontSize: tiny, color: c.foregroundMuted };
  const height = width < 560 ? 26 : 22;
  const label = (at: number) => date.format(at) + " · " + t(kinds[days.get(at) ?? 0]);
  const preview = hover ?? selected;
  const swatch = (value: number) => <View style={{ flex: 1, borderRadius: 3, overflow: "hidden",
    backgroundColor: value === 0 ? c.surface2 : value === 2 ? c.statusWarning : c.statusSuccess }}>
    {value === 3 ? <View style={{ width: "50%", height: "100%", alignSelf: "flex-end", backgroundColor: c.statusWarning }} /> : null}
  </View>;
  const arrow = (earlier: boolean) => {
    const disabled = earlier ? first <= Math.min(...days.keys()) : offset === 0;
    return <Pressable accessibilityRole="button" accessibilityLabel={t(earlier ? "previous" : "next")}
      accessibilityState={{ disabled }} disabled={disabled} onPress={() => {
        if (selected !== null) onSelect(null);
        setHover(undefined);
        setOffset(Math.max(0, offset + (earlier ? columns : -columns)));
      }}
      style={({ pressed }) => ({ width: 28, height: 28, alignItems: "center", justifyContent: "center",
        borderRadius: 8, borderWidth: 1, borderColor: c.border, opacity: disabled ? 0.35 : pressed ? 0.6 : 1 })}>
      <Icon name={earlier ? "ChevronLeft" : "ChevronRight"} size={16} color={c.foreground} />
    </Pressable>;
  };
  return <View style={{ ...ui.panel, backgroundColor: c.surface1, borderColor: c.border, gap: 8 }}>
    <View style={{ ...ui.wrap, justifyContent: "space-between" }}>
      <Text style={{ color: c.foreground, fontSize: base, fontWeight: "600" }}>{t("title")}</Text>
      <View style={{ ...ui.row, maxWidth: "100%" }}>
        {arrow(true)}
        <Text style={{ ...caption, flexShrink: 1 }}>{date.formatRange?.(first, last) ?? (date.format(first) + " – " + date.format(last))}</Text>
        {arrow(false)}
      </View>
    </View>
    <View style={{ flexDirection: "row" }}>
      <View style={{ width: 21, paddingTop: 20 }}>
        {Array.from({ length: 7 }, (_, i) => <Text key={i} style={{ ...caption, lineHeight: height }}>
          {weekday.format(day(first, i))}
        </Text>)}
      </View>
      <View style={{ ...ui.grow, flexDirection: "row" }} onLayout={e => setWidth(Math.round(e.nativeEvent.layout.width))}>
        {Array.from({ length: columns }, (_, i) => {
          const start = day(first, i * 7);
          const showMonth = i ? new Date(start).getDate() <= 7 : month.format(start) === month.format(day(start, 7));
          return <View key={start} style={ui.grow}>
            <View style={{ height: 20, width: 48, paddingHorizontal: 2, alignSelf: i === columns - 1 ? "flex-end" : "flex-start" }}>
              {showMonth ? <Text style={{ ...caption, textAlign: i === columns - 1 ? "right" : "left" }}>{month.format(start)}</Text> : null}
            </View>
            {Array.from({ length: 7 }, (_, j) => {
              const at = day(start, j);
              if (at > last) return null;
              const active = at === selected;
              return <Pressable key={at} accessibilityRole="button" accessibilityLabel={label(at)}
                accessibilityState={{ selected: active }} onPress={() => onSelect(active ? null : at)}
                onHoverIn={() => setHover(at)} onHoverOut={() => setHover(undefined)}
                onFocus={() => setHover(at)} onBlur={() => setHover(undefined)}
                style={{ height, padding: 1, borderRadius: 5, borderWidth: 1,
                  borderColor: active ? c.foreground : hover === at ? c.foregroundMuted : "transparent" }}>
                {swatch(days.get(at) ?? 0)}
              </Pressable>;
            })}
          </View>;
        })}
      </View>
    </View>
    <View style={{ ...ui.wrap, justifyContent: "space-between", minHeight: 24 }}>
      <View style={{ ...ui.wrap, columnGap: 12 }}>
        {kinds.map((key, value) => <View key={key} style={{ ...ui.row, gap: 5 }}>
          <View style={{ width: 12, height: 12 }}>{swatch(value)}</View>
          <Text style={caption}>{t(key)}</Text>
        </View>)}
      </View>
      {preview !== null ? <Text style={{ ...caption, fontSize: small, color: c.foreground }}>{label(preview)}</Text> : null}
      {selected !== null ? <Pressable accessibilityRole="button" onPress={() => onSelect(null)} hitSlop={4}>
        <Text style={{ color: c.accent, fontSize: small }}>{t("clear")}</Text>
      </Pressable> : null}
    </View>
  </View>;
}
