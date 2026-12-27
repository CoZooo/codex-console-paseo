import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { posix as path } from 'node:path'
import ts from 'typescript'
import { checkIdentity, version } from './release.mjs'

const write = process.argv.includes('--pack')
if (write) mkdirSync('dist', { recursive: true })
const output = write ? ['--pack-destination', 'dist'] : ['--dry-run']
const [pack] = JSON.parse(execFileSync('npm', ['pack', ...output, '--json', '--offline', '--ignore-scripts'], { encoding: 'utf8' }))
if (pack.version !== version) throw Error('Unexpected package version')
const packed = new Set(pack.files.map(file => file.path))
const read = file => readFileSync(file, 'utf8')
const manifest = JSON.parse(read('paseo-plugin.json'))
if (manifest.id !== 'codex-console' || manifest.name !== 'Codex Console') throw Error('Unexpected Paseo plugin identity')
const expected = new Set(['package.json', 'paseo-plugin.json', 'README.md', 'LICENSE', 'NOTICE.md', 'index.server.ts', 'index.client.tsx'])
for (const [locale, listing] of Object.entries({ en: manifest, ...manifest.translations })) {
  expected.add(locale === 'en' ? 'OVERVIEW.md' : 'OVERVIEW.' + locale + '.md')
  if (!listing.media?.length) throw Error('Missing listing media: ' + locale)
  for (const media of listing.media) expected.add(media)
}

const privateData = [
  /[\w.+-]+@(?!example\.(?:com|net|org)(?![\w.-]))[\w.-]+\.[a-z]{2,}/i,
  /\/(?:Users|home)\/[\w.-]+|[A-Z]:\\+Users\\+[^\\\s]+/i,
  /\b(?:sk-|npm_|gh[pousr]_|github_pat_|Bearer\s+)[\w.-]{16,}/i,
  /\b(?:access_?token|refresh_?token|api_?key|_authToken)["']?\s*[:=]\s*["'][\w.+=/-]{12,}["']/i,
  /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/,
]
function translations(value, prefix = '') {
  if (typeof value === 'string') return [prefix + ':' + (value.match(/\{\{[^}]+\}\}/g) ?? []).sort().join(',')]
  return Object.entries(value).flatMap(([key, child]) => translations(child, prefix + '.' + key)).sort()
}

// 遍历时加入每个本地依赖，确保两个入口所需的文件都在包内。
for (const file of expected) {
  if (!packed.has(file)) throw Error('Missing package file: ' + file)
  if (file.endsWith('.png')) {
    if (readFileSync(file).subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw Error('Invalid PNG: ' + file)
    continue
  }
  const source = read(file)
  if (privateData.some(pattern => pattern.test(source))) throw Error('Check for private data: ' + file)
  if (/\.tsx?$/.test(file)) {
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (fileName.startsWith('.')) expected.add(path.join(path.dirname(file), fileName))
    }
  }
  if (file.endsWith('/en.json')) {
    const base = translations(JSON.parse(source))
    for (const locale of Object.keys(manifest.translations)) {
      const target = path.join(path.dirname(file), locale + '.json')
      expected.add(target)
      const keys = translations(JSON.parse(read(target)))
      if (keys.length !== base.length || keys.some((key, i) => key !== base[i])) throw Error('Check translation keys and placeholders: ' + target)
    }
  }
}
for (const file of packed) if (!expected.has(file)) throw Error('Unexpected package file: ' + file)
if (write) {
  const dir = mkdtempSync(path.join(tmpdir(), 'codex-console-install-'))
  execFileSync('npm', ['install', '--prefix', dir, '--ignore-scripts', '--offline', '--no-audit', '--no-fund',
    '--omit=dev', './dist/' + pack.filename], { stdio: 'inherit' })
  const installed = path.join(dir, 'node_modules', pack.name)
  checkIdentity(JSON.parse(read(path.join(installed, 'package.json'))))
  for (const file of packed) {
    if (!readFileSync(file).equals(readFileSync(path.join(installed, file)))) throw Error('Installed file differs: ' + file)
  }
  console.log(pack.filename + ' ' + pack.integrity)
}
console.log('Checked ' + pack.id + ' (' + packed.size + ' files)')
