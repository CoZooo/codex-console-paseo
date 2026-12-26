import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";

type Theme = PluginSurfaceProps["theme"];
export const ConsoleTheme = createContext<Theme | null>(null);

export function useTheme() {
  const theme = useContext(ConsoleTheme);
  if (!theme) throw new Error("Missing console theme");
  const { colors: c, fontSize: size } = theme;
  const small = size?.sm ?? 12;
  return { c, small, tiny: Math.max(small - 1, 10), base: size?.base ?? 14, large: size?.lg ?? 16, title: size?.xl ?? 20 };
}

export const ui = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  wrap: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 },
  grow: { flex: 1, minWidth: 0 },
  num: { fontVariant: ["tabular-nums"] },
  panel: { borderWidth: 1, borderRadius: 12, padding: 14, gap: 12 },
});

// Paseo 的 Loading 是文件预览遮罩；普通查询只在等待较久时显示进度。
export function useDelayedBusy(busy: boolean) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!busy) {
      setShow(false);
      return;
    }
    const timer = setTimeout(() => setShow(true), 250);
    return () => clearTimeout(timer);
  }, [busy]);
  return busy && show;
}

export function Pending() {
  const { c } = useTheme();
  const visible = useDelayedBusy(true);
  return <View style={{ minHeight: 44, justifyContent: "center" }}>
    {visible ? <ActivityIndicator size="small" color={c.accent} /> : null}
  </View>;
}

type ButtonProps = {
  label: string;
  icon?: string;
  onPress: () => void;
  selected?: boolean;
  busy?: boolean;
  disabled?: boolean;
  primary?: boolean;
  compact?: boolean;
  accessibilityLabel?: string;
};

export function Button({ label, icon, onPress, selected, busy, disabled, primary, compact, accessibilityLabel }: ButtonProps) {
  const { c, small } = useTheme();
  const fg = primary ? c.accentForeground : c.foreground;
  const inactive = !!(busy || disabled);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected, busy, disabled: inactive }}
      disabled={inactive}
      hitSlop={3}
      onPress={onPress}
      style={(state) => ({
        ...ui.row, gap: 5, paddingHorizontal: compact ? 8 : 11,
        minHeight: compact ? 28 : 34, justifyContent: "center", maxWidth: "100%",
        borderRadius: 8, borderWidth: 1, borderColor: primary || selected ? c.accent : c.border,
        backgroundColor: primary ? c.accent : selected || (state as { hovered?: boolean }).hovered ? c.surface2 : c.surface0,
        opacity: inactive || state.pressed ? 0.55 : 1,
      })}
    >
      {busy ? <ActivityIndicator size={14} color={fg} /> : icon ?
        <Icon name={icon} size={14} color={!primary && selected ? c.accent : fg} /> : null}
      <Text style={{ ...ui.num, fontSize: small, flexShrink: 1, fontWeight: selected || primary ? "600" : "500", color: fg }}>{label}</Text>
    </Pressable>
  );
}

export function Notice({ children, warning, icon = "Info" }: { children: ReactNode; warning?: boolean; icon?: string }) {
  const { c, small } = useTheme();
  return (
    <View style={{ ...ui.row, alignItems: "flex-start" }} accessibilityLiveRegion="polite">
      <Icon name={icon} color={warning ? c.statusWarning : c.foregroundMuted} size={small + 3} />
      <Text style={{ ...ui.grow, fontSize: small, lineHeight: small + 6, color: warning ? c.foreground : c.foregroundMuted }}>{children}</Text>
    </View>
  );
}

export function Bar({ value, color }: { value: number; color: string }) {
  const { c } = useTheme();
  return (
    <View style={{ backgroundColor: c.surface2, height: 5, borderRadius: 3, overflow: "hidden" }}>
      <View style={{ width: `${Math.max(0, Math.min(100, value))}%`, height: 5, borderRadius: 3, backgroundColor: color }} />
    </View>
  );
}
