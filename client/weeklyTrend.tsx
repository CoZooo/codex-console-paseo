import { useTranslation } from "@getpaseo/plugin/client";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { Weekly } from "../shared/types.ts";
import { messages } from "./messages.ts";
import { useFormat } from "./format.ts";
import { Button, ui, useTheme } from "./ui.tsx";

export function WeeklyTrend({ week }: { week: Weekly }) {
  const { t, locale } = useTranslation(messages);
  const { tokens, stamp } = useFormat();
  const { c, small, tiny } = useTheme();
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState<number>();
  const [money, setMoney] = useState(false);
  const readings = week.trend;
  if (!readings || readings.length < 2) return null;
  const priced = readings.filter(r => r.dollars != null && r.dollarsLeft != null);
  const canSwitch = priced.length >= 2 && priced.at(-1) === readings.at(-1);
  const usd = canSwitch && money;
  const format = (n: number) => usd ? n.toLocaleString(locale, { style: "currency", currency: "USD" }) : tokens(n);
  const dots = readings.flatMap((r, index) => {
    const total = usd ? r.dollars : r.capacity;
    const left = usd ? r.dollarsLeft : r.remaining;
    return total == null || left == null ? [] : [{ at: r.at, index, total, left }];
  });
  const first = dots[0], last = dots[dots.length - 1];
  const selected = dots.find(p => p.at === at) ?? last;
  const peak = Math.max(...dots.map(p => p.total));
  const low = Math.min(...dots.map(p => p.left));
  const height = 72;
  const x = (time: number) => 4 + (width - 8) * (time - first.at) / (last.at - first.at);
  const y = (value: number) => 4 + height * (peak === low ? 0.5 : (peak - value) / (peak - low));
  const series = [
    { key: "total", label: t("trend.total"), color: c.foregroundMuted },
    { key: "left", label: t("trend.left"), color: c.accent },
  ] as const;
  const choose = (value: boolean) => { setMoney(value); setAt(undefined); };
  const caption = { ...ui.num, fontSize: tiny, color: c.foregroundMuted };
  return <View style={{ gap: 6 }}>
    <View style={{ ...ui.wrap, justifyContent: "space-between" }}>
      <Text style={{ fontSize: small, fontWeight: "600", color: c.foreground }}>{t("trend.title")}</Text>
      {canSwitch ? <View style={ui.row}>
        <Button compact selected={!usd} label={t("trend.tokens")} onPress={() => choose(false)} />
        <Button compact selected={usd} label={t("trend.usd")} onPress={() => choose(true)} />
      </View> : null}
    </View>
    <View onLayout={e => setWidth(Math.round(e.nativeEvent.layout.width))} style={{ height: height + 8 }}>
      {[0, 0.5, 1].map(f => <View key={f} style={{ position: "absolute", height: 1, top: 4 + height*f,
        left: 0, right: 0, backgroundColor: c.border }} />)}
      {width > 8 ? <>
        <View style={{ position: "absolute", width: 1, left: x(selected.at), top: 0, bottom: 0, backgroundColor: c.border }} />
        {series.map(({ key, color }) => dots.map((p, i) => {
          const before = dots[i-1];
          const dx = before ? x(p.at) - x(before.at) : 0;
          const dy = before ? y(p[key]) - y(before[key]) : 0;
          const length = Math.hypot(dx, dy);
          const size = p === selected ? 8 : 3;
          return <View key={key + p.at} pointerEvents="none" style={{ position: "absolute", left: x(p.at), top: y(p[key]) }}>
            {before && before.index + 1 === p.index ? <View style={{ position: "absolute", backgroundColor: color,
              width: length, height: 2, left: -(dx + length)/2, top: -dy/2 - 1,
              transform: [{ rotate: Math.atan2(dy, dx) + "rad" }] }} /> : null}
            <View style={{ position: "absolute", left: -size/2, top: -size/2, width: size, height: size,
              borderRadius: size, backgroundColor: color }} />
          </View>;
        }))}
        {dots.map((p, i) => {
          const pick = () => setAt(p.at);
          return <Pressable key={p.at} onHoverIn={pick} onFocus={pick} onPress={pick}
            accessibilityRole="button" accessibilityState={{ selected: selected === p }}
            accessibilityLabel={t("trend.reading", { time: stamp(p.at), total: format(p.total), left: format(p.left) })}
            style={{ position: "absolute", top: 0, bottom: 0,
              left: i ? (x(dots[i-1].at) + x(p.at))/2 : 0,
              right: p === last ? 0 : width - (x(dots[i+1].at) + x(p.at))/2 }} />;
        })}
      </> : null}
    </View>
    <View style={{ ...ui.row, justifyContent: "space-between" }}>
      <Text style={{...caption, color: selected === first ? c.foreground : c.foregroundMuted}}>{stamp(first.at)}</Text>
      {selected !== first && selected !== last ?
        <Text numberOfLines={1} style={{...caption, flexShrink:1, color:c.foreground}}>{stamp(selected.at)}</Text> : null}
      <Text style={{...caption, color: selected === last ? c.foreground : c.foregroundMuted}}>{stamp(last.at)}</Text>
    </View>
    <View style={{ ...ui.wrap, columnGap: 12 }}>
      {series.map(({ key, label, color }) => <View key={key} style={{ ...ui.row, gap: 5 }}>
        <View style={{ width: 12, height: 3, borderRadius: 2, backgroundColor: color }} />
        <Text style={{ ...caption, color: c.foreground }}>{label} {format(selected[key])}</Text>
      </View>)}
    </View>
  </View>;
}
