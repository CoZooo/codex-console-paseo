import { usePaseo } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Button, Notice, ui, useTheme } from "../ui.tsx";
import { useMessages } from "./messages.ts";
import { prepareAnswers, type Pending, type Prompt } from "./model.ts";
import { readQuestions, type usePending } from "./activity.ts";

function Question({ prompt, values, set, busy }: {
  prompt: Prompt; values: string[]; set: (value: string[]) => void; busy: boolean;
}) {
  const { t } = useMessages();
  const { c, small, base } = useTheme();
  const extra = values.find(answer => !prompt.options.some(option => option.label === answer)) ?? "";
  const multiple = !!prompt.multiSelect;
  return <View style={{ gap: 7 }}>
    {prompt.header !== prompt.question ? <Text style={{ fontSize: small, color: c.foregroundMuted }}>{prompt.header}</Text> : null}
    <Text selectable style={{ fontSize: base, fontWeight: "600", color: c.foreground }}>{prompt.question}</Text>
    {prompt.options.length ? <Text style={{ fontSize: small, color: c.foregroundMuted }}>{t(multiple ? "multi" : "single")}</Text> : null}
    {prompt.options.map((option, index) => {
      const checked = values.includes(option.label);
      return <Pressable key={index} accessibilityRole={multiple ? "checkbox" : "radio"}
        accessibilityLabel={t("confirmChoice", { question: prompt.question, choice: option.label })}
        accessibilityState={{ checked, disabled: busy }} disabled={busy}
        onPress={() => set(checked ? values.filter(label => label !== option.label) :
          multiple ? [...values, option.label] : [option.label])}
        style={{ ...ui.row, backgroundColor: checked ? c.surface2 : c.surface0, padding: 9, borderWidth: 1,
          borderColor: checked ? c.accent : c.border, borderRadius: 8 }}>
        <Icon name={multiple ? checked ? "SquareCheck" : "Square" : checked ? "CircleDot" : "Circle"}
          size={14} color={checked ? c.accent : c.foregroundMuted} />
        <View style={{ ...ui.grow, gap: 2 }}>
          <Text style={{ color: c.foreground, fontSize: small }}>{option.label}</Text>
          {option.description ? <Text style={{ color: c.foregroundMuted, fontSize: small }}>{option.description}</Text> : null}
        </View>
      </Pressable>;
    })}
    {!prompt.options.length || prompt.isOther ? <TextInput multiline value={extra} editable={!busy}
      onChangeText={text => set([...(multiple ? values.filter(label => label !== extra) : []), ...(text ? [text] : [])])}
      accessibilityLabel={prompt.question} placeholder={t(prompt.options.length ? "other" : "free")}
      placeholderTextColor={c.foregroundMuted}
      style={{ fontSize: base, minHeight: 42, color: c.foreground, padding: 9, borderWidth: 1, borderColor: c.border, borderRadius: 8 }} /> : null}
    {multiple && values.some(label => label.includes(",")) ? <Notice warning>{t("comma")}</Notice> : null}
  </View>;
}

function Form({ request, agentId, reload }: { request: Pending; agentId: string; reload: () => void }) {
  const paseo = usePaseo();
  const { t } = useMessages();
  const { c, small } = useTheme();
  const toast = useToast();
  const [choices, setChoices] = useState<Record<string, string[]>>({});
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const answers = prepareAnswers(request, choices);
  const count = request.questions.filter(q => Object.hasOwn(choices, q.id) && choices[q.id].some(s => s.trim())).length;
  const send = async () => {
    if (!answers || submitting.current) return;
    submitting.current = true;
    setError(false);
    setBusy(true);
    try {
      // 原生问答也能回复，提交前再次核对请求，避免误答已变化的问题。
      const current = (await readQuestions(paseo, agentId)).find(r => r.id === request.id);
      if (!current || JSON.stringify(current) !== JSON.stringify(request)) throw new Error("stale");
      await paseo.agents.ref(agentId).respondToPermission({
        requestId: request.id, response: { behavior: "allow", updatedInput: { answers } },
      });
      toast.show(t("submitted"));
    } catch {
      setError(true);
      setBusy(false);
      submitting.current = false;
    } finally { reload(); }
  };
  return <View style={{ ...ui.panel, backgroundColor: c.surface1, borderColor: c.border }}>
    {request.questions.length > 1 ? <Text style={{ color: c.foregroundMuted, fontSize: small }}>
      {t("filled", { n: count, total: request.questions.length })}
    </Text> : null}
    {request.questions.map(q => <Question key={q.id} prompt={q}
      values={Object.hasOwn(choices, q.id) ? choices[q.id] : []} busy={busy}
      set={value => setChoices(prev => ({ ...prev, [q.id]: value }))} />)}
    {error ? <Notice warning>{t("failed")}</Notice> : null}
    <Button label={t("reply")} icon="Send" primary busy={busy} disabled={!answers} onPress={() => void send()} />
  </View>;
}

export function PendingForms({ pending, agentId }: { pending: ReturnType<typeof usePending>; agentId: string }) {
  const { data, refetch, isError } = pending;
  const { t } = useMessages();
  const reload = () => void refetch();
  if (isError) return <Button label={t("retry")} onPress={reload} />;
  return <>{data?.map(request => <Form key={JSON.stringify(request)} request={request} agentId={agentId} reload={reload} />)}</>;
}
