import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const project = 'CoZooo/codex-console-paseo'
const name = 'codex-console-paseo'
const registry = 'https://registry.npmjs.org/'
const listing = 'cozooo/codex-console'
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
export const version = pkg.version
const tag = 'v' + version
const filename = name + '-' + version + '.tgz'
const archive = './dist/' + filename
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

export function checkIdentity(data) {
  if (!stable.test(version) || data.name !== name || data.version !== version || data.private ||
      data.repository?.url !== 'git+https://github.com/' + project + '.git' || data.license !== 'Apache-2.0')
    throw Error('Unexpected npm package, repository, license or version')
}

checkIdentity(pkg)
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
for (const source of [lock, lock.packages['']]) {
  if (source.name !== name || source.version !== version) throw Error('package-lock.json does not match package.json')
}

function summary(message) {
  console.log(message)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n\n')
}

export function checkRef(env, head) {
  if (env.GITHUB_REPOSITORY !== project || env.GITHUB_REF !== 'refs/tags/' + tag ||
      !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA) || env.GITHUB_SHA !== head ||
      !['release', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME))
    throw Error('Choose the published ' + tag + ' tag at the original commit in ' + project)
}

function verifyCheckout() {
  checkRef(process.env, execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim())
}

async function json(url, { headers, missing = false } = {}) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(20000), redirect: 'error' })
  if (missing && response.status === 404) return null
  if (!response.ok) throw Error(url + ' returned ' + response.status)
  return response.json()
}

function api(path) {
  return json('https://api.github.com/repos/' + project + path, {
    headers: { Authorization: 'Bearer ' + process.env.GH_TOKEN, Accept: 'application/vnd.github+json' },
  })
}

export async function verifyRelease(sha, read = api) {
  const [repo, release, commit] = await Promise.all([read(''), read('/releases/latest'), read('/commits/refs/tags/' + tag)])
  if (repo.private || repo.fork || repo.full_name !== project || release.draft || release.prerelease ||
      release.tag_name !== tag || commit.sha !== sha)
    throw Error('Only the latest stable GitHub release at the original public tag can be published.')
  return release
}

export function hasAsset(release, digest) {
  const asset = release.assets.find(item => item.name === filename)
  if (!asset) return false
  if (asset.state !== 'uploaded' || asset.digest !== digest)
    throw Error('Release asset differs from the tested package. Automatic replacement is disabled.')
  return true
}

export function npmPlan(record, integrity) {
  if (!record) return 'bootstrap'
  const published = record.versions?.[version]
  if (published) {
    if (published.dist?.integrity !== integrity) throw Error('Published npm package differs from this build.')
    return 'published'
  }
  const latest = record['dist-tags']?.latest
  if (latest && (!stable.test(latest) || latest.localeCompare(version, 'en', { numeric: true }) >= 0))
    throw Error('Refusing to move npm latest backwards.')
  return 'publish'
}

function previewOrPublish(record, preview, integrity) {
  if (preview && record?.versions?.[version]) return summary('Version already published. Tested the local installation only.')
  const plan = preview ? 'preview' : npmPlan(record, integrity)
  if (plan === 'bootstrap') {
    throw Error('First publication requires an npm account.')
  }
  if (plan !== 'published') {
    execFileSync('npm', ['publish', archive, '--ignore-scripts', '--access', 'public', '--registry', registry,
      ...(preview ? ['--dry-run'] : [])], { stdio: 'inherit' })
  }
  summary(name + '@' + version + ': ' + (preview ? 'dry run' : plan === 'published' ? 'already matches this build' : 'published'))
}

async function listingStatus() {
  const url = 'https://plugins.paseo.sh/plugins/' + listing + '.json'
  try {
    const item = await json(url, { missing: true })
    if (!item) return summary('Paseo: not listed.')
    if (item.id !== listing || item.artifact?.kind !== 'npm' || item.artifact.package !== name || !stable.test(item.artifact.version))
      throw Error('Unexpected Paseo listing source')
    summary('[Paseo](' + url + '): listed version ' + item.artifact.version + ', npm version ' + version + '.')
  } catch (error) {
    console.warn('::warning::Paseo listing check failed: ' + error.message)
  }
}

async function main(command) {
  const env = process.env
  if (command === 'plan') {
    const publish = env.PUBLISH === 'true'
    if (publish) verifyCheckout()
    return appendFileSync(env.GITHUB_OUTPUT, 'tag=' + tag + '\npublish=' + publish + '\n')
  }
  if (command === 'status') return listingStatus()
  if (!['preview', 'assets', 'npm'].includes(command)) throw Error('Expected plan, preview, assets, npm or status')
  checkIdentity(JSON.parse(execFileSync('tar', ['-xOf', archive, 'package/package.json'])))
  const bytes = readFileSync(archive)
  const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex')
  if (command === 'preview') {
    summary(filename + ' · ' + digest)
    return previewOrPublish(await json(registry + name, { missing: true }), true)
  }
  if (env.RELEASE_TAG !== tag) throw Error('Version mismatch between jobs')
  verifyCheckout()
  const [release, record] = await Promise.all([
    verifyRelease(env.GITHUB_SHA),
    json(registry + name, { missing: true }),
  ])
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
  if (command === 'assets') {
    npmPlan(record, integrity)
    if (!hasAsset(release, digest)) {
      execFileSync('gh', ['release', 'upload', tag, '--repo', project, archive], { stdio: 'inherit' })
      if (!hasAsset(await api('/releases/' + release.id), digest)) throw Error('Missing release asset')
    }
    return summary(filename + ' · ' + digest)
  }
  if (!hasAsset(release, digest)) throw Error('Missing release asset')
  previewOrPublish(record, false, integrity)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv[2])
