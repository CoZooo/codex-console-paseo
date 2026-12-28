import { useTranslation } from '@getpaseo/plugin/client'
import { Icon, ScrollView } from '@getpaseo/plugin/client/ui'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Modal, Pressable, Text, View, useWindowDimensions } from 'react-native'
import { ui, useTheme } from '../ui.tsx'
import { messages } from './messages.ts'
import { placement, type Anchor } from './model.ts'

export function useNumbers() {
  const { t, locale } = useTranslation(messages)
  const format = (n: number, digits = 0) => n.toLocaleString(locale, { maximumFractionDigits: digits })
  const decimal = (n: number) => n.toLocaleString(locale, { maximumFractionDigits: 1, minimumFractionDigits: 1 })
  const tokens = (n: number) => {
    const unit = n >= 1e9 ? 'billion' : n >= 1e6 ? 'million' : n >= 1e3 ? 'thousand' : undefined
    if (!unit) return format(n)
    const value = n / (unit === 'billion' ? 1e9 : unit === 'million' ? 1e6 : 1e3)
    return t(unit, { n: format(value, value < 100 ? 1 : 0) })
  }
  const pct = (fraction: number) => fraction.toLocaleString(locale, {
    style: 'percent', maximumFractionDigits: fraction > 0 && fraction < 0.01 ? 1 : 0,
  })
  const seconds = (ms: number) => t('seconds', { value: decimal(ms / 1000) })
  const relative = (at: number) => {
    const minutes = (Date.now() - at) / 60000
    if (minutes < 1) return t('justNow')
    if (minutes < 60) return t('relativeMinutes', { n: format(Math.floor(minutes)) })
    if (minutes < 1440) return t('relativeHours', { n: format(Math.floor(minutes / 60)) })
    return t('relativeDays', { n: format(Math.floor(minutes / 1440)) })
  }
  return { t, locale, format, decimal, tokens, pct, seconds, relative }
}

export function Metric({ label, value, note, color, info }: {
  label: string; value: string; note?: string; color?: string; info?: string
}) {
  const { c, small, tiny } = useTheme()
  const [hint, setHint] = useState(false)
  return <View style={{ gap: 5 }}>
    <View style={{ ...ui.row, minHeight: 18, gap: 6 }}>
      {color ? <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: color }} /> : null}
      <View style={{ ...ui.grow, ...ui.row, gap: 5 }}>
        <Text style={{ fontSize: small, flexShrink: 1, color: c.foreground }}>{label}</Text>
        {info ? <Pressable accessibilityLabel={info} accessibilityRole="button" hitSlop={5}
          accessibilityState={{ expanded: hint }} onPress={() => setHint(v => !v)}>
          <Icon name="Info" size={small} color={c.foregroundMuted} />
        </Pressable> : null}
      </View>
      {note ? <Text numberOfLines={1} style={{ ...ui.num, color: c.foregroundMuted, fontSize: tiny, maxWidth: '43%' }}>{note}</Text> : null}
      <Text style={{ ...ui.num, color: c.foreground, fontSize: small, textAlign: 'right', minWidth: 42, fontWeight: '500' }}>{value}</Text>
    </View>
    {hint && info ? <Text style={{ fontSize: tiny, lineHeight: tiny + 5, color: c.foregroundMuted }}>{info}</Text> : null}
  </View>
}

export function Caption({ children }: { children: ReactNode }) {
  const { c, tiny } = useTheme()
  return <Text style={{ fontSize: tiny, color: c.foregroundMuted, fontWeight: '600' }}>{children}</Text>
}

export function Divider() {
  const { c } = useTheme()
  return <View style={{ backgroundColor: c.border, height: 1 }} />
}

type PanelProps = {
  title: string; icon: string; color: string; label: string; sheet: boolean; caption?: string
  trailing?: ReactNode; openConsole?: () => void; at?: number; bill?: () => void; refresh: () => void
  children: ReactNode
}

export function Panel({ title, caption, icon, color, label, sheet, trailing, openConsole, at, bill, children, refresh }: PanelProps) {
  const { c, small, base, tiny } = useTheme()
  const { t, relative } = useNumbers()
  const anchor = useRef<View>(null)
  const [opened, setOpened] = useState<{ anchor?: Anchor }>()
  const [, setNow] = useState(Date.now)
  const { width, height } = useWindowDimensions()
  const close = () => setOpened(undefined)
  const rect = opened?.anchor && placement(opened.anchor, width, height)
  const show = () => {
    refresh()
    if (sheet || !anchor.current?.measureInWindow) setOpened({})
    else anchor.current.measureInWindow((x, y, width) => setOpened({ anchor: { x, y, width } }))
  }
  useEffect(() => { close() }, [width, height])
  useEffect(() => {
    if (!opened) return
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [opened])
  return <View ref={anchor} collapsable={false}>
    <Pressable accessibilityRole="button" accessibilityLabel={[title, label].filter(Boolean).join(' · ')}
      accessibilityState={{ expanded: !!opened }} onPress={show} hitSlop={3}
      style={s => ({ ...ui.row, gap: 3, minWidth: 28, minHeight: 28, justifyContent: 'center', paddingHorizontal: 3, borderRadius: 8,
        backgroundColor: opened || s.pressed || (s as {hovered?: boolean}).hovered ? c.surface2 : 'transparent' })}>
      <Icon name={icon} size={small + 2} color={color} />
      {label ? <Text numberOfLines={1} style={{ ...ui.num, color: icon === 'Gauge' ? color : c.foreground, fontSize: small }}>
        {label}
      </Text> : null}
    </Pressable>
    {opened ? <Modal transparent visible animationType="none" onRequestClose={close}>
      <View style={{ flex: 1 }} accessibilityViewIsModal>
        <Pressable accessibilityRole="button" accessibilityLabel={t('close')} onPress={close}
          style={{ flex: 1, backgroundColor: rect ? 'transparent' : c.foreground, opacity: 0.22 }} />
        <View style={{ position: 'absolute', backgroundColor: c.surface0, borderColor: c.border, borderWidth: 1,
          borderTopLeftRadius: 16, borderTopRightRadius: 16, overflow: 'hidden', shadowColor: c.foreground,
          shadowOpacity: 0.14, shadowRadius: 16, shadowOffset: { width: 0, height: 5 }, elevation: 10,
          ...(rect ? { ...rect, borderRadius: 16 } : { left: 0, right: 0, bottom: 0, maxHeight: height * 0.82 }) }}>
          <View style={{ ...ui.row, paddingVertical: 11, paddingHorizontal: 14 }}>
            <Text style={{ color: c.foreground, fontSize: base, fontWeight: '600' }}>{title}</Text>
            <Text numberOfLines={1} style={{ ...ui.grow, fontSize: small, color: c.foregroundMuted }}>{caption}</Text>
            {trailing}
            {openConsole ? <Pressable accessibilityRole="button" accessibilityLabel={t('console')}
              onPress={() => { close(); openConsole() }}
              style={{ ...ui.row, gap: 4, paddingVertical: 5, paddingHorizontal: 9, borderRadius: 8, backgroundColor: c.surface2 }}>
              <Text style={{ fontSize: small, fontWeight: '600', color: c.foreground }}>{t('console')}</Text>
              <Icon name="ArrowUpRight" size={small} color={c.foregroundMuted} />
            </Pressable> : null}
            {!rect ? <Pressable accessibilityRole="button" accessibilityLabel={t('close')} hitSlop={6} onPress={close}>
              <Icon name="X" size={17} color={c.foregroundMuted} />
            </Pressable> : null}
          </View>
          <Divider />
          <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ padding: 14, gap: 13 }}>
            {children}
          </ScrollView>
          {bill || at ? <>
            <Divider />
            <View style={{ ...ui.row, paddingHorizontal: 14, paddingTop: 10, paddingBottom: rect ? 11 : 28, backgroundColor: c.surface1 }}>
              <Text numberOfLines={1} style={{ ...ui.grow, fontSize: tiny, color: c.foregroundMuted }}>
                {at ? t('updated', { time: relative(at) }) : ''}
              </Text>
              {bill ? <Pressable accessibilityRole="button" hitSlop={6} style={{ ...ui.row, gap: 3 }}
                onPress={() => { close(); bill() }}>
                <Text style={{ fontSize: small, fontWeight: '600', color: c.accent }}>{t('bill')}</Text>
                <Icon name="ChevronRight" size={13} color={c.accent} />
              </Pressable> : null}
            </View>
          </> : null}
        </View>
      </View>
    </Modal> : null}
  </View>
}
