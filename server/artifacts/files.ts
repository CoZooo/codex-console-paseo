import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import type { Artifact } from '../../shared/artifacts.ts'

export type Owner = { agentId: string; workspaceId: string; root: string; cwd: string }
export type FileInfo = { item: Artifact; absolute: string; ino: number; dev: number; mtime: number }

const imageTypes = new Map([['.png', 'png'], ['.jpg', 'jpeg'], ['.jpeg', 'jpeg'], ['.webp', 'webp'], ['.gif', 'gif']])
const source = /^\.(?:txt|csv|js|jsx|ts|tsx|cjs|mjs|css|scss|html|xml|json|py|rs|rb|go|c|cpp|h|hpp|java|kt|swift|sql|sh|yaml|yml|toml|dart|vue|svelte|gradle|cs|lua|php|zig|ex|exs|r|scala)$/i
const restricted = /(?:^|[._-])(?:auth|api[-_]?keys?|passwords?|secrets?|private|credentials?|access[-_]?tokens?|tokens?|keys?|env|certs?|cookies?|logins?|id_rsa|id_ed25519|id_ecdsa|keychain|ssh|aws|gnupg|wallet|sessions?|gateway|providers|settings|config|service[-_]?account)(?:[._-]|$)/i
const ignored = /^(?:node_modules|vendor|dist|build|target|coverage|deriveddata|__pycache__|library)$/i
const unsafe = /[\x00-\x1f\x7f\\:\u202a-\u202e\u2066-\u2069]/
const sensitive = /-----BEGIN [^\r\n]*PRIVATE KEY|(?:\b(?:sk|rk|pk)-[a-z0-9_-]{10,}|\bgh[pousr]_[\w-]{8,}|\bgithub_pat_|\bAKIA[A-Z0-9]{16}|\beyJ[\w-]{8,}\.[\w-]{6,}\.|\bbearer\s+[\w+./=-]{6,}|\b(?:api[-_]?key|secret|password|private[-_]?key|(?:access|refresh|id)[-_]?token|authorization)["']?\s*[:=]\s*["']?\S+)/i

function inside(root: string, path: string) {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}

export function cleanText(value: string) {
  return !value.includes('\0') && !sensitive.test(value)
}

export async function checkedOwner(agentId: string, workspaceId: string, directory: string, cwd: string): Promise<Owner | undefined> {
  if (!isAbsolute(directory) || !isAbsolute(cwd) || !inside(directory, cwd)) return
  const root = await realpath(directory)
  const current = await realpath(cwd)
  if (root === parse(root).root || root === homedir() || !inside(root, current)) return
  if (root.split(sep).some(segment => segment.startsWith('.') && segment !== '.paseo')) return
  if (!(await lstat(root)).isDirectory()) return
  return { agentId, workspaceId, root, cwd: current }
}

export async function verifyFile(owner: Owner, path: string, at: number): Promise<FileInfo | undefined> {
  if (path.length > 1024 || unsafe.test(path) || path.split('/').includes('..')) return
  const absolute = resolve(owner.cwd, path)
  if (!inside(owner.root, absolute)) return
  const parts = relative(owner.root, absolute).split(sep)
  if (parts.some(part => !part || part.startsWith('.') || ignored.test(part) || restricted.test(part) || sensitive.test(part))) return
  const ext = extname(absolute).toLowerCase()
  const kind = imageTypes.has(ext) ? 'image' : /^\.md(?:x|own)?$|^\.markdown$/.test(ext) ? 'markdown' : source.test(ext) ? 'code' : null
  if (!kind) return
  let current = owner.root
  for (const part of parts.slice(0, -1)) {
    current = join(current, part)
    if (!(await lstat(current)).isDirectory()) return
  }
  const info = await lstat(absolute)
  if (!info.isFile() || info.nlink !== 1 || await realpath(absolute) !== absolute) return
  const { ino, dev, size: bytes, mtimeMs: mtime } = info
  const { workspaceId, agentId } = owner
  const key = createHash('sha256').update(JSON.stringify([workspaceId, agentId, absolute, ino, dev, bytes, mtime])).digest('hex')
  return { absolute, ino, dev, mtime, item: { agentId, workspaceId, path: parts.join('/'), bytes, kind, key, at } }
}

function imageFormat(name: string, bytes: Buffer) {
  const type = imageTypes.get(extname(name).toLowerCase())
  if (type === 'png' && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return type
  if (type === 'jpeg' && bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return type
  if (type === 'gif' && /^GIF8[79]a/.test(bytes.subarray(0, 6).toString())) return type
  if (type === 'webp' && /^RIFF....WEBP$/s.test(bytes.subarray(0, 12).toString('latin1'))) return type
}

export async function preview(file: FileInfo) {
  const { absolute, item } = file
  if (item.bytes > (item.kind === 'image' ? 1_048_576 : 131_072)) return
  // 清单生成和用户点击之间文件可能被替换，读取前再次检查打开的文件。
  const handle = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.ino !== file.ino || stat.dev !== file.dev ||
      stat.mtimeMs !== file.mtime || stat.size !== item.bytes || await realpath(absolute) !== absolute) return
    const bytes = Buffer.alloc(stat.size)
    const result = await handle.read(bytes, 0, bytes.length, 0)
    if (result.bytesRead !== stat.size) return
    if (item.kind === 'image') {
      const type = imageFormat(basename(absolute), bytes)
      if (type) return { kind: 'image' as const, uri: 'data:image/' + type + ';base64,' + bytes.toString('base64') }
      return
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (cleanText(text)) return { kind: 'text' as const, text }
  } finally {
    await handle.close()
  }
}
