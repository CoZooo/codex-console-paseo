// 改编自 Dubias（MIT，见随包声明），版本 10d6bf2。
import wasm from './rerank-wasm.ts'

interface Kernel {
  memory: { buffer:ArrayBuffer }
  allocate: (words: number) => number
  adjust: () => number
  adjust_v2: () => number
}

declare const WebAssembly: {
  Module: new (bytes: Uint8Array) => object
  Instance: new (module: object) => { exports: Kernel }
}

let instance: Kernel | undefined
function kernel() {
  if (!instance) {
    const bytes = Buffer.from(wasm, 'base64')
    instance = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports
  }
  return instance
}

function packGroup(answers: number[][]) {
  return answers.flatMap(values => [values.length, ...values])
}

export function rerank(scores: number[], answers: number[][], references: number[][], version: 1 | 2) {
  if (answers.length !== 3 || answers.some(x => x.length < 80)) return scores
  const top = scores.map((_, i) => i).sort((a, b) => scores[b] - scores[a]).slice(0, 4)
  const query = packGroup(answers)
  const size = 1 + top.reduce((n, i) => n + references[i].length, 0) + query.length
  const api = kernel()
  const offset = api.allocate(size)
  const input = new Uint32Array(api.memory.buffer, offset, size)
  input[0] = top.length
  let pos = 1
  for (const i of top) {
    input.set(references[i], pos)
    pos += references[i].length
  }
  input.set(query, pos)
  const output = version === 2 ? api.adjust_v2() : api.adjust()
  if (!output) throw new Error('reference-groups')
  const delta = new Float64Array(api.memory.buffer, output, top.length)
  const ranking = scores.slice()
  top.forEach((i, j) => { ranking[i] += delta[j] })
  if (!ranking.every(Number.isFinite)) throw new Error('shortlist')
  return ranking
}
