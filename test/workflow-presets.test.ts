import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PluginComposer, PluginPaseoApi } from '@getpaseo/plugin/client'
import { applyPreset, capture, codexModels, phaseGuard, type CatalogModel } from '../client/workflowModel.ts'

const catalog: CatalogModel[] = [
  { id: 'old', label: 'Old', isDefault: true, thinkingOptions: [{ id: 'low', label: 'Low' }] },
  { id: 'new', label: 'New', aliases: ['next'], thinkingOptions: [{ id: 'high', label: 'High' }] },
]
function mock() {
  const actions: unknown[] = []
  const agent: PluginComposer['agent'] = {
    provider: 'codex', model: 'old', mode: 'restricted', thinking: 'low',
    options: { plan_mode: false, approval_policy: 'on-request' }, metadata: { choice: 'gateway' },
  }
  const composer = {
    agent,
    async setModel(id: string) { actions.push(['model', id]) },
    async setThinking(id: string) { actions.push(['effort', id]) },
    async setOptions(patch: Record<string, unknown>) { actions.push(['options', patch]) },
  }
  return { composer, actions }
}

test('planning and execution switch only the collaboration option and requested model settings', async () => {
  const { composer, actions } = mock()
  const before = structuredClone(composer.agent)
  const preset = { model: 'next', thinking: 'high' }
  assert.equal(await applyPreset(composer, 'planner', preset, catalog), undefined)
  assert.deepEqual(actions, [['model', 'new'], ['effort', 'high'], ['options', { plan_mode: true }]])
  assert.deepEqual(composer.agent, before)
  actions.length = 0
  composer.agent = { ...before, options: { ...before.options, plan_mode: true } }
  assert.equal(await applyPreset(composer, 'executor', { model: '', thinking: '' }, []), undefined)
  assert.deepEqual(actions, [['options', { plan_mode: false }]])
  assert.deepEqual(capture(composer.agent), { model: 'old', thinking: 'low' })
})

test('preflight blocks unavailable settings, busy sessions, pending approvals and foreign providers', async () => {
  const { composer, actions } = mock()
  const state = { provider: 'codex', status: 'idle', controls: [{ type: 'toggle', key: 'plan_mode' }] }
  assert.equal(phaseGuard(state, 'planner', composer), undefined)
  assert.equal(phaseGuard({ ...state, activeTurn: {} }, 'planner', composer), 'busy')
  assert.equal(phaseGuard({ ...state, pendingPermissions: [{}] }, 'executor', composer), 'busy')
  assert.equal(phaseGuard({ ...state, status: 'running' }, 'executor', composer), 'busy')
  assert.equal(phaseGuard({ ...state, controls: [] }, 'planner', composer), 'unsupported')
  assert.equal(await applyPreset(composer, 'planner', { model: 'missing', thinking: '' }, catalog), 'modelUnavailable')
  assert.equal(await applyPreset(composer, 'planner', { model: 'new', thinking: 'unavailable' }, catalog), 'effortUnavailable')
  composer.agent = { ...composer.agent, provider: 'other' }
  assert.equal(capture(composer.agent), undefined)
  assert.equal(await applyPreset(composer, 'planner', { model: 'new', thinking: 'high' }, catalog), 'phaseError')
  assert.deepEqual(actions, [])
})

test('restores the original model and effort when Paseo rejects the final option', async () => {
  const { composer, actions } = mock()
  composer.setOptions = async () => { throw new Error('not supported') }
  assert.equal(await applyPreset(composer, 'planner', { model: 'new', thinking: 'high' }, catalog), 'phaseError')
  assert.deepEqual(actions, [['model', 'new'], ['effort', 'high'], ['model', 'old'], ['effort', 'low']])
})

test('model choices come from the current Codex snapshot, excluding unavailable entries', async () => {
  const providers = { snapshot: async () => ({ entries: [
    { provider: 'other', enabled: true, models: [{ id: 'hidden' }] },
    { provider: 'codex', enabled: true, models: [...catalog, { id: 'retired', isSelectable: false }] },
  ] }) } as unknown as PluginPaseoApi['providers']
  assert.deepEqual(await codexModels({ providers }), catalog)
})
