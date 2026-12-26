import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkRef, hasAsset, npmPlan, verifyRelease, version } from './release.mjs'

const project = 'CoZooo/codex-console-paseo'
const sha = 'a'.repeat(40)
const tag = 'v' + version

test('only the published upstream tag can enter either write job', async () => {
  const env = { GITHUB_REPOSITORY: project, GITHUB_REF: 'refs/tags/' + tag, GITHUB_SHA: sha, GITHUB_EVENT_NAME: 'workflow_dispatch' }
  checkRef(env, sha)
  checkRef({ ...env, GITHUB_EVENT_NAME: 'release' }, sha)
  for (const invalid of [
    { GITHUB_REF: 'refs/heads/master' }, { GITHUB_REF: 'refs/tags/' + tag + '-beta' },
    { GITHUB_REPOSITORY: 'other/fork' }, { GITHUB_EVENT_NAME: 'pull_request' },
  ]) assert.throws(() => checkRef({ ...env, ...invalid }, sha))
  assert.throws(() => checkRef(env, 'b'.repeat(40)))

  const release = { tag_name: tag, draft: false, prerelease: false }
  const records = { '': { full_name: project }, '/releases/latest': release, ['/commits/refs/tags/' + tag]: { sha } }
  const verify = overrides => verifyRelease(sha, path => overrides[path] ?? records[path])
  assert.equal(await verify({}), release)
  for (const invalid of [{ draft: true }, { prerelease: true }, { tag_name: tag + '-other' }])
    await assert.rejects(verify({ '/releases/latest': { ...release, ...invalid } }))
  await assert.rejects(verify({ ['/commits/refs/tags/' + tag]: { sha: 'b'.repeat(40) } }))
  await assert.rejects(verify({ '': { full_name: project, private: true } }))
})

test('reruns reuse exact release assets and npm versions, refusing conflicts and rollbacks', () => {
  const asset = { name: 'codex-console-paseo-' + version + '.tgz', state: 'uploaded', digest: 'sha256:expected' }
  assert.equal(hasAsset({ assets: [] }, asset.digest), false)
  assert.equal(hasAsset({ assets: [asset] }, asset.digest), true)
  assert.throws(() => hasAsset({ assets: [asset] }, 'sha256:changed'))
  assert.throws(() => hasAsset({ assets: [{ ...asset, state: 'new' }] }, asset.digest))

  const integrity = 'sha512-expected'
  const versions = { [version]: { dist: { integrity } } }
  assert.equal(npmPlan(null, integrity), 'bootstrap')
  assert.equal(npmPlan({ versions: {} }, integrity), 'publish')
  assert.equal(npmPlan({ versions }, integrity), 'published')
  assert.throws(() => npmPlan({ versions }, 'sha512-changed'))
  assert.throws(() => npmPlan({ 'dist-tags': { latest: '99999.0.0' } }, integrity))
})
