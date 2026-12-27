import {
  useComposer, usePaseo, useRpc, useTranslation, type PluginAgentCommandContext,
  type PluginClientContext, type PluginComposerItemProps,
} from '@getpaseo/plugin/client'
import { Select, useToast } from '@getpaseo/plugin/client/ui'
import { useQueryClient } from '@tanstack/react-query'
import { settingsRpc } from '../shared/controls.ts'
import { preferences, useConfig } from './appearance.tsx'
import { applyPreset, capture, codexModels, phaseGuard, type Phase } from './workflowModel.ts'

const phases = ['planner', 'executor'] as const

function WorkflowSelect({ host }: PluginComposerItemProps) {
  const { t } = useTranslation(preferences)
  const composer = useComposer()
  const paseo = usePaseo()
  const config = useConfig(host.id)
  const save = useRpc(settingsRpc)
  const cache = useQueryClient()
  const toast = useToast()
  if (composer.agent.provider !== 'codex' || !config.data) return null
  const current = capture(composer.agent)
  const live = composer.context === 'agent'
  if (live && (!config.data.appearance.showPresetCapture || !current)) return null
  const presets = config.data.workflow
  return <Select title={t(live ? 'capture' : 'profiles')} icon="ListChecks" value="current"
    options={[
      { value:'current', label:t(live ? 'capture' : 'selectPhase') },
      ...phases.map(phase => ({
        value:phase,
        label:live ? t('presets', { phase:t(phase) }) : t(phase),
        description:[(live ? current?.model : presets[phase].model) || t('inherit'),
          (live ? current?.thinking : presets[phase].thinking) || t('inherit')].join(' · '),
      })),
    ]}
    onValueChange={async ({ value }) => {
      if (value !== 'planner' && value !== 'executor') return
      if (live && current) {
        try {
          const latest = await save({})
          const saved = await save({ workflow: { ...latest.workflow, [value]: current } })
          cache.setQueryData(['codex-console', host.id, 'controls'], saved)
          toast.show(t('captured', { phase:t(value), model:current.model }))
        } catch {
          throw new Error(t('failure'))
        }
        return
      }
      const catalog = await codexModels(paseo).catch(() => [])
      const error = await applyPreset(composer, value, presets[value], catalog)
      if (error) throw new Error(t(error))
      toast.show(t('applied', { phase:t(value) }))
    }} />
}

export function registerWorkflow(client: PluginClientContext): () => void {
  const pending = new Set<string>()
  async function apply(phase: Phase, context: PluginAgentCommandContext & { args: string }) {
    const { agent, args, paseo } = context
    const text = (key: 'phaseError' | 'empty' | 'unsupported' | 'busy' | 'partial' | 'modelUnavailable' | 'effortUnavailable') =>
      client.i18n.t(preferences, key)
    if (args.trim()) throw new Error(text('empty'))
    if (agent.provider !== 'codex') throw new Error(text('phaseError'))
    if (agent.status !== 'idle' || pending.has(agent.id)) throw new Error(text('busy'))
    pending.add(agent.id)
    try {
      const [config, catalog, state] = await Promise.all([
        context.rpc(settingsRpc, {}), codexModels(paseo).catch(() => []), paseo.agents.ref(agent.id).refresh(),
      ])
      const [composer] = context.composers({ agentId: agent.id })
      if (!composer || composer.context !== 'agent') throw new Error(text('phaseError'))
      const blocked = phaseGuard(state?.agent, phase, composer)
      if (blocked) throw new Error(text(blocked))
      const error = await applyPreset(composer, phase, config.workflow[phase], catalog)
      if (error) throw new Error(text(error))
    } finally {
      pending.delete(agent.id)
    }
  }
  const dispose = [
    client.addComposerItem({ id:'workflow', Component:WorkflowSelect }),
    ...phases.map(phase => client.addSlashCommand({
      name:phase === 'planner' ? 'plan-model' : 'execute-model',
      description:preferences.message(phase === 'planner' ? 'applyPlanner' : 'applyExecutor'),
      argumentHint:preferences.message('empty'),
      context:'agent',
      onSubmit:context => apply(phase, context),
    })),
  ]
  return () => dispose.forEach(remove => void remove())
}
