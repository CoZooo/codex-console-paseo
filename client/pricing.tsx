import { defineTranslations, useRpc, useTranslation } from "@getpaseo/plugin/client";
import type { RpcOutput } from "@getpaseo/plugin";
import { Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { priceRpc, pricingRpc, resetPricingRpc } from "../shared/contracts.ts";
import { pricingKey, validModel } from "../shared/pricing.ts";
import type { Price } from "../shared/types.ts";
import { Button, Notice, ui, Pending, useTheme } from "./ui.tsx";
import en from "./locales/pricing/en.json";
import zhCN from "./locales/pricing/zh-CN.json";

const messages = defineTranslations({ resources: { en, "zh-CN": zhCN } });
type Row = RpcOutput<typeof pricingRpc>["models"][number];
type Change = { model: string; price: Price | null } | { confirm: true };
const baseRates = ["input", "cached", "output"] as const;
const longRates = ["longInput", "longCached", "longOutput"] as const;
const filters = ["all", "missing", "used", "custom", "builtin"] as const;
type Filter = typeof filters[number];
const maxRate = 1_000_000;
const maxThreshold = 1_000_000_000;

function includes(row: Row, filter: Filter) {
  switch (filter) {
    case "all": return true;
    case "used": return row.seen;
    case "custom": return !!row.custom;
    case "builtin": return !!row.standard;
    case "missing": return !row.custom && !row.standard;
  }
}

function decimal(value: string) {
  const text = value.trim().replace(",", ".");
  return /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) ? Number(text) : NaN;
}

function usePrices() {
  const { locale, t } = useTranslation(messages);
  const fmt = (n: number) => n.toLocaleString(locale, { maximumFractionDigits: 12 });
  const rates = (price: Price, long = false) => (long ? longRates : baseRates)
    .map(key => (price[key] ?? 0).toLocaleString(locale, {
      style: "currency", currency: "USD", maximumFractionDigits: 12, minimumFractionDigits: 0,
    })).join(" / ");
  return { locale, t, fmt, rates };
}

type EditorProps = {
  row?: Row;
  initialModel?: string;
  models: Row[];
  edit: (model: string) => void;
  cancel: () => void;
  save: (change: Change) => void;
  busy: boolean;
  failed: boolean;
};

function Editor({ row, initialModel, models, edit, cancel, save, busy, failed }: EditorProps) {
  const { t, fmt, rates, locale } = usePrices();
  const { c, small, base } = useTheme();
  const basePrice = row?.custom ?? row?.standard;
  const [name, setName] = useState(row?.model ?? initialModel ?? "");
  const [long, setLong] = useState(!!basePrice?.longContextThreshold);
  const [submitted, setSubmitted] = useState(false);
  const [fields, setFields] = useState(() => {
    const field = (key: keyof Price) => basePrice?.[key]?.toLocaleString(locale, {
      useGrouping: false, maximumFractionDigits: 12, numberingSystem: "latn",
    }) ?? "";
    return {
      input: field("input"), cached: field("cached"), output: field("output"),
      longInput: field("longInput"), longCached: field("longCached"), longOutput: field("longOutput"),
      longContextThreshold: field("longContextThreshold"),
    };
  });
  const id = pricingKey(name.trim());
  const duplicate = !row && models.find(m => m.model === id);
  const invalidName = !validModel(id);
  const threshold = Number(fields.longContextThreshold.trim());
  const invalidThreshold = long && (!/^\d+$/.test(fields.longContextThreshold.trim()) || !Number.isSafeInteger(threshold)
    || threshold < 1 || threshold > maxThreshold);
  const invalidFields = [...baseRates, ...(long ? longRates : [])].some(k => {
    const value = decimal(fields[k]);
    return !Number.isFinite(value) || value < 0 || value > maxRate;
  });
  const saveModel = () => {
    setSubmitted(true);
    if (invalidName || duplicate || invalidFields || invalidThreshold || busy) return;
    const price: Price = {
      input: decimal(fields.input), cached: decimal(fields.cached), output: decimal(fields.output),
    };
    if (long) {
      price.longContextThreshold = threshold;
      price.longInput = decimal(fields.longInput);
      price.longCached = decimal(fields.longCached);
      price.longOutput = decimal(fields.longOutput);
    }
    save({ model: id, price });
  };

  const text = { color: c.foregroundMuted, fontSize: small, lineHeight: small + 5 };
  const inputBox = {
    backgroundColor: c.surface0, borderWidth: 1, borderColor: c.border, borderRadius: 7, paddingHorizontal: 9,
  };
  const field = (key: keyof Price, label: string, tier: string) => (
    <View key={key} style={{ flexGrow: 1, flexBasis: 96, minWidth: 96, gap: 4 }}>
      <Text style={text}>{label}</Text>
      <View style={{ ...inputBox, ...ui.row, gap: 4 }}>
        {key !== "longContextThreshold" ? <Text style={text}>$</Text> : null}
        <TextInput
          accessibilityLabel={t("field", { model: name || t("untitled"), tier, field: label })}
          editable={!busy} value={fields[key]} maxLength={24} autoCorrect={false}
          keyboardType={key === "longContextThreshold" ? "number-pad" : "decimal-pad"}
          placeholder={key === "longContextThreshold" ? "" : t("placeholder")}
          placeholderTextColor={c.foregroundMuted}
          onChangeText={value => setFields(old => ({ ...old, [key]: value }))}
          style={{ ...ui.grow, ...ui.num, color: c.foreground, fontSize: base, paddingVertical: 8 }}
        />
      </View>
    </View>
  );
  return <View style={{ gap: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: c.border }}>
    {!row ? <>
      <TextInput accessibilityLabel={t("key")} placeholder={t("key")} value={name}
        editable={!busy} autoCorrect={false} autoCapitalize="none" maxLength={256}
        placeholderTextColor={c.foregroundMuted} onChangeText={setName}
        style={{ ...inputBox, color: c.foreground, fontSize: base, paddingVertical: 9 }} />
      {duplicate ? <View style={{ gap: 8 }}>
        <Notice>{t("duplicate", { model: duplicate.model })}</Notice>
        <Button label={t("open")} onPress={() => edit(duplicate.model)} disabled={busy} />
      </View> : !invalidName && id !== name.trim() ? <Notice>{t("canonical", { model: id })}</Notice> : null}
    </> : null}
    {row?.aliases.length ? <Text selectable style={text}>{t("alias", { aliases: row.aliases.join(" · ") })}</Text> : null}
    {row?.standard && row.custom ? <View style={{ gap: 4 }}>
      <Text style={{ ...text, ...ui.num }}>{t("reference", { rates: rates(row.standard) })}</Text>
      {row.standard.longContextThreshold ? <Text style={{ ...text, ...ui.num }}>
        {t("referenceLong", { n: fmt(row.standard.longContextThreshold), rates: rates(row.standard, true) })}
      </Text> : null}
    </View> : null}
    {!duplicate ? <>
      <View style={{ ...ui.wrap, alignItems: "flex-end", gap: 10 }}>
        {baseRates.map(key => field(key, t(key), t("base")))}
      </View>
      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: long, disabled: busy }}
        disabled={busy} onPress={() => setLong(!long)} style={{ ...ui.row, minHeight: 28 }}>
        <Icon name={long ? "SquareCheck" : "Square"} size={16} color={long ? c.accent : c.foregroundMuted} />
        <Text style={{ ...ui.grow, fontSize: base, color: c.foreground }}>{t("longOn")}</Text>
      </Pressable>
      {long ? <View style={{ gap: 10 }}>
        <Text style={text}>{t("longHint")}</Text>
        <View style={{ ...ui.wrap, alignItems: "flex-end", gap: 10 }}>
          {field("longContextThreshold", t("threshold"), t("long"))}
          {longRates.map((key, index) => field(key, t(baseRates[index]), t("long")))}
        </View>
      </View> : null}
      {submitted && (invalidName || invalidThreshold || invalidFields) ? <Notice warning>
        {invalidName ? t("invalidKey") : invalidThreshold ? t("invalidThreshold", { max: fmt(maxThreshold) })
          : t("invalidRate", { max: fmt(maxRate) })}
      </Notice> : null}
    </> : null}
    {failed ? <Notice warning>{t("saveError")}</Notice> : null}
    <View style={{ ...ui.wrap, justifyContent: "flex-end" }}>
      {row?.custom ? <Button compact icon="RotateCcw" label={t(row.standard ? "restore" : "remove")}
        disabled={busy} onPress={() => save({ model: row.model, price: null })} /> : null}
      <Button compact label={t("cancel")} disabled={busy} onPress={cancel} />
      {!duplicate ? <Button primary compact icon="Check" label={t("save")} busy={busy} onPress={saveModel} /> : null}
    </View>
  </View>;
}

export function PricingPanel({ host, focus, close }: { host: string; focus?: string; close: () => void }) {
  const { t, fmt, rates } = usePrices();
  const { c, small, tiny, base, title } = useTheme();
  const read = useRpc(pricingRpc);
  const write = useRpc(priceRpc);
  const reset = useRpc(resetPricingRpc);
  const toast = useToast();
  const cache = useQueryClient();
  const rpcKey = ["codex-console", host] as const;
  const query = useQuery({ queryKey: [...rpcKey, "pricing"], queryFn: () => read({}), staleTime: 60_000 });
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [first, setFirst] = useState(focus ? pricingKey(focus) : "");
  const [active, setActive] = useState(first);
  const [adding, setAdding] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const mutation = useMutation({
    mutationFn: async (change: Change) => {
      const result = "confirm" in change ? await reset(change) : await write(change);
      if (!result.ok) throw new Error(t("saveError"));
    },
    onSuccess: async (_, change) => {
      await cache.invalidateQueries({ queryKey: rpcKey,
        predicate:q=>["pricing","accounts","stats","audit"].includes(String(q.queryKey[2])) });
      setAdding(false);
      setActive("");
      setConfirm(false);
      toast.show(t("confirm" in change ? "resetDone" : change.price ? "saved" : "restored"), { variant: "success" });
    },
  });
  useEffect(() => {
    setSearch("");
    setFilter("all");
    setFirst(focus ? pricingKey(focus) : "");
    setActive(focus ? pricingKey(focus) : "");
    setAdding(false);
    setConfirm(false);
  }, [host, focus]);
  const models = query.data?.models ?? [];
  const editing = models.find(row => row.model === active);
  const matches = (row: Row) => [row.model, ...row.aliases].some(value => value.toLowerCase().includes(search.trim().toLowerCase()));
  const rows = models.filter(m => matches(m) && includes(m, filter)).sort((a, b) =>
    Number(b.model === first) - Number(a.model === first) ||
    Number(includes(b, "missing")) - Number(includes(a, "missing")) ||
    Number(b.seen) - Number(a.seen) || a.model.localeCompare(b.model));
  const customCount = models.filter(m => !!m.custom).length;
  const busy = mutation.isPending;
  const edit = (id: string) => {
    mutation.reset();
    setConfirm(false);
    setAdding(false);
    setActive(id);
    if (id && (adding || !rows.some(r => r.model === id))) {
      setFirst(id);
      setFilter("all");
      setSearch("");
    }
  };
  const editorProps = {
    models, busy, failed: mutation.isError,
    save: (change: Change) => mutation.mutate(change),
    cancel: () => edit(""),
    edit,
  };
  const input = {
    fontSize: base, color: c.foreground, backgroundColor: c.surface0, borderColor: c.border,
    borderWidth: 1, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8,
  };
  const badge = (label: string, color: string) => <Text style={{
    color, backgroundColor: c.surface2, fontSize: tiny, fontWeight: "500", paddingHorizontal: 7,
    paddingVertical: 3, borderRadius: 6,
  }}>{label}</Text>;

  return <View style={{ ...ui.grow, gap: 12 }}>
    <View style={ui.wrap}>
      <Text accessibilityRole="header" style={{ ...ui.grow, fontWeight: "600", fontSize: title, color: c.foreground }}>
        {t("title")}
      </Text>
      <Button compact disabled={busy} label={t("back")} icon="ArrowLeft" onPress={close} />
    </View>
    <Text style={{ color: c.foregroundMuted, fontSize: small, lineHeight: small + 5 }}>{t("hint")}</Text>
    {query.isError && query.data?<Notice warning>{t("readError")}</Notice>:null}
    {query.isPending ? <Pending /> : query.isError && !query.data ?
      <View style={{ gap: 8 }}>
        <Notice warning>{t("readError")}</Notice>
        <Button label={t("retry")} onPress={() => void query.refetch()} />
      </View> :
      <ScrollView style={ui.grow} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 10, paddingBottom: 24 }}>
        <View style={ui.wrap}>
          <TextInput placeholder={t("search")} accessibilityLabel={t("search")} editable={!busy}
            autoCapitalize="none" autoCorrect={false} value={search} placeholderTextColor={c.foregroundMuted}
            onChangeText={text => { setSearch(text); edit(""); }}
            style={{ ...input, flexGrow: 1, flexBasis: 166, minWidth: 125 }} />
          <Button icon="Plus" label={t("add")} disabled={busy || adding}
            onPress={() => { edit(""); setAdding(true); }} />
          {customCount ? <Button icon="RotateCcw" label={t("resetAll")} disabled={busy || confirm}
            onPress={() => { edit(""); setConfirm(true); }} /> : null}
        </View>
        {confirm ? <View style={{ ...ui.panel, backgroundColor: c.surface1, borderColor: c.statusWarning }}>
          <Notice warning>{t("confirm", { n: fmt(customCount) })}</Notice>
          {mutation.isError ? <Notice warning>{t("saveError")}</Notice> : null}
          <View style={{ ...ui.wrap, justifyContent: "flex-end" }}>
            <Button label={t("cancel")} compact disabled={busy} onPress={() => edit("")} />
            <Button label={t("confirmAll")} primary compact busy={busy} onPress={() => mutation.mutate({ confirm: true })} />
          </View>
        </View> : null}
        {adding || (active && !editing) ? <View style={{ ...ui.panel, backgroundColor: c.surface1, borderColor: c.accent }}>
          <Text style={{ color: c.foreground, fontWeight: "600", fontSize: base }}>{t("add")}</Text>
          <Editor key={active} {...editorProps} initialModel={active || search.trim()} />
        </View> : null}
        <View style={ui.wrap}>
          {filters.map(f => <Button key={f} compact label={t("filter", {
            label: t(f), n: fmt(models.filter(m => matches(m) && includes(m, f)).length),
          })} selected={filter === f} disabled={busy} onPress={() => { setFilter(f); edit(""); }} />)}
        </View>
        {rows.length ?
          <Text style={{ color: c.foregroundMuted, fontSize: small }}>{t("rateOrder")}</Text> :
          <View style={{ gap: 8 }}>
            <Notice>{t("noMatch")}</Notice>
            {search || filter !== "all" ? <Button compact label={t("clear")} disabled={busy}
              onPress={() => { setFilter("all"); setSearch(""); }} /> : null}
          </View>}
        {rows.map(row => {
          const open = active === row.model;
          const price = row.custom ?? row.standard;
          return <View key={row.model} style={{ ...ui.panel, padding: 12, backgroundColor: c.surface1, borderColor: open ? c.accent : c.border }}>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: open, disabled: busy }}
              disabled={busy} style={ui.row} onPress={() => edit(open ? "" : row.model)}>
              <View style={{ ...ui.grow, gap: 6 }}>
                <View style={ui.wrap}>
                  <Text style={{ fontWeight: "600", fontSize: base, color: c.foreground, flexShrink: 1 }}>{row.model}</Text>
                  {row.custom ? badge(t(row.standard ? "override" : "custom"), c.accent)
                    : row.standard ? badge(t("builtin"), c.foregroundMuted) : badge(t("missing"), c.statusWarning)}
                  {row.seen ? badge(t("used"), c.foregroundMuted) : null}
                  {row.aliases.length ? badge(t("aliasCount", { n: fmt(row.aliases.length) }), c.foregroundMuted) : null}
                </View>
                {price ? <Text style={{ ...ui.num, color: c.foreground, fontSize: small }}>{rates(price)}</Text> : null}
                {price?.longContextThreshold ? <Text style={{ ...ui.num, color: c.foregroundMuted, fontSize: small }}>
                  {t("longSummary", { n: fmt(price.longContextThreshold) })} · {rates(price, true)}
                </Text> : null}
              </View>
              <Icon name={open ? "ChevronUp" : "ChevronDown"} color={c.foregroundMuted} size={15} />
            </Pressable>
            {open ? <Editor {...editorProps} row={row} /> : null}
          </View>;
        })}
      </ScrollView>}
  </View>;
}
