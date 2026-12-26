import type { PluginComposer, PluginPaseoApi } from '@getpaseo/plugin/client'

export type Phase = 'planner' | 'executor'
export type Preset = { model: string; thinking: string }
export type CatalogModel = {
  id: string
  label: string
  aliases?: string[]
  isDefault?: boolean
  thinkingOptions?: { id: string; label: string }[]
}

type Composer = Pick<PluginComposer, 'agent' | 'setModel' | 'setThinking' | 'setOptions'>
type Live = {
  provider: string; status: string; activeTurn?: unknown; pendingPermissions?: readonly unknown[]
  controls?: readonly { type: string; key: string }[] | null
}

export function phaseGuard(live: Live | undefined, phase: Phase, composer: Composer | undefined) {
  if (!live || live.provider !== 'codex' || !composer || composer.agent.provider !== 'codex') return 'phaseError'
  if (live.status !== 'idle' || live.activeTurn || live.pendingPermissions?.length) return 'busy'
  if (!live.controls?.some(control => control.type === 'toggle' && control.key === 'plan_mode')
    && composer.agent.options.plan_mode !== (phase === 'planner')) return 'unsupported'
}

export async function codexModels(paseo: Pick<PluginPaseoApi, 'providers'>): Promise<CatalogModel[]> {
  const snapshot = await paseo.providers.snapshot()
  const entry = snapshot.entries.find(item => item.provider === 'codex' && item.enabled)
  return entry?.models?.filter(model => model.isSelectable !== false) ?? []
}

export function findModel(catalog: CatalogModel[], id: string | null) {
  if (!id) return catalog.find(model => model.isDefault)
  return catalog.find(model => model.id === id) ?? catalog.find(model => model.aliases?.includes(id))
}

export function capture(agent: PluginComposer['agent']): Preset | undefined {
  if (agent.provider !== 'codex' || !agent.model || agent.model.length > 150 || (agent.thinking?.length ?? 0) > 60) return
  return { model: agent.model, thinking: agent.thinking ?? '' }
}

export async function applyPreset(composer: Composer, phase: Phase, preset: Preset, catalog: CatalogModel[]) {
  const before = composer.agent
  if (before.provider !== 'codex') return 'phaseError'
  const target = findModel(catalog, preset.model || before.model)
  const changeModel = preset.model && preset.model !== before.model && target?.id !== before.model
  if (changeModel && !target) return 'modelUnavailable'
  const changeThinking = preset.thinking && (changeModel || preset.thinking !== before.thinking)
  if (changeThinking && !target?.thinkingOptions?.some(option => option.id === preset.thinking)) return 'effortUnavailable'
  const plan = phase === 'planner'
  let modelChanged = false
  let thinkingChanged = false
  try {
    if (changeModel && target) {
      await composer.setModel(target.id)
      modelChanged = true
    }
    if (changeThinking) {
      await composer.setThinking(preset.thinking)
      thinkingChanged = true
    }
    // Codex 通过 plan_mode 切换协作方式；setMode 改的是权限。
    if (before.options.plan_mode !== plan) await composer.setOptions({ plan_mode: plan })
    return undefined
  } catch {
    try {
      if (modelChanged && before.model) await composer.setModel(before.model)
      if ((thinkingChanged || modelChanged) && before.thinking) await composer.setThinking(before.thinking)
    } catch {
      return 'partial'
    }
    return (modelChanged && !before.model) || (thinkingChanged && !before.thinking) ? 'partial' : 'phaseError'
  }
}
