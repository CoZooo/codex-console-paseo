import { parseNumbers } from '../../shared/fingerprintNumbers.ts'
import { calibrateRanking, rankSharedNumbers, sequenceShape, type SharedDetector } from './dubias/ranking.ts'

export { generateChallenges } from './dubias/challenges.ts'
export { parseNumbers }

export type ReferenceBank = {
  built_at: string
  reference_sha256?: string
  models: { id:string; display_name:string; family:string; family_name:string; response_count:number }[]
}
type Output = { text:string; expected_count:number }
export type Detector = (outputs:Output[], strict?:boolean) => {
  results:{model:string; display_name:string; family_name:string; score:number; probability:number|null}[]
  used_outputs:number
  sequence:{model_like:boolean} | null
}

function check(ok:unknown): asserts ok {
  if (!ok) throw new Error('invalid-detector')
}

// Dubias 将浮点数按字节位置分成四列，头部引用按写入顺序连续排列。
function decode(bytes:Uint8Array):SharedDetector {
  check(bytes.byteLength>=8 && bytes.byteLength<=64*1024*1024)
  const header=new DataView(bytes.buffer,bytes.byteOffset,4).getUint32(0,true)
  const start=Math.ceil((header+4)/4)*4
  const count=(bytes.length-start)/4
  check(header>0 && header<=1024*1024 && count>0 && Number.isInteger(count))
  const scratch=new DataView(new ArrayBuffer(4))
  let next=0
  const json=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(4,4+header))
  const detector=JSON.parse(json,(_,v)=>{
    if (!v || typeof v!=='object' || !Object.hasOwn(v,'$f32')) return v
    check(v.$f32===next && Number.isSafeInteger(v.n) && v.n>0 && v.n<=count-next)
    const values:number[]=[]
    for (let i=0;i<v.n;i++,next++) {
      for(let k=0;k<4;k++) scratch.setUint8(k,bytes[start+k*count+next])
      const value=scratch.getFloat32(0,true)
      check(Number.isFinite(value))
      values.push(value)
    }
    return values
  })
  check(next===count && detector?.schema==='shared-detector-v2')
  return detector
}

function vector(v:number[],size:number,positive=false) {
  check(Array.isArray(v) && v.length===size && v.every(n=>Number.isFinite(n) && (!positive || n>0)))
}

function matrix(m:number[][],rows:number,width:number) {
  check(Array.isArray(m) && m.length===rows)
  for (const v of m) vector(v,width)
}

function validate(detector:SharedDetector,bank:ReferenceBank) {
  const {model_ids:ids,response_counts:counts,ranker:r,rerank,rerank_version:version}=detector
  const size=bank.models.length
  check(size>=2 && size<=2048 && detector.bank_built_at===bank.built_at)
  check(bank.reference_sha256===undefined || bank.reference_sha256===detector.source_reference_sha256)
  check(Array.isArray(ids) && ids.length===size && new Set(ids).size===size)
  vector(counts,size,true)
  check(bank.models.every((m,i)=>m.id===ids[i] && m.response_count===counts[i]))
  const dims=[355,74,102,220]
  for (const params of [r.head_params,r.full_params,r.positional.params]) {
    check(Array.isArray(params) && params.length===(params===r.positional.params ? 4 : 2))
    params.forEach((p,i)=>{vector(p.mean,dims[i]);vector(p.scale,dims[i],true)})
  }
  matrix(r.lda_weights,size,429)
  vector(r.lda_bias,size)
  matrix(r.positional.weights,size,751)
  vector(r.positional.bias,size)
  check(Number.isFinite(r.blend.frequency) && Number.isFinite(r.blend.positional))
  check(Array.isArray(r.references) && r.references.length===size)
  r.references.forEach((refs,i)=>matrix(refs,counts[i],429))
  const {hellinger,ordered_blocks:ordered}=r.bank
  for (const b of [hellinger,ordered]) {
    const n=b===hellinger ? 355 : 74
    vector(b.feature_mean,n)
    vector(b.feature_scale,n,true)
    matrix(b.nuisance_basis,b.nuisance_basis.length,n)
    matrix(b.centroids,size,n)
  }
  check(Array.isArray(ordered.environment_centroids) && ordered.environment_centroids.length>0)
  for (const m of ordered.environment_centroids) matrix(m,size,74)
  if (detector.calibration) check(Array.isArray(detector.calibration.binding?.model_ids))
  if (!rerank) return
  check((version===undefined || version===1 || version===2) && Array.isArray(rerank) && rerank.length===size)
  // 重排核只读取已验证的整数三元组。不接受来自更新文件的可执行内容。
  const groups=rerank.map(row=>{
    check(Array.isArray(row) && Number.isInteger(row[0]) && row[0]>=1 && row[0]<=1024)
    let cursor=1
    for (let i=0;i<3*row[0];i++) {
      const length=row[cursor++]
      check(Number.isInteger(length) && length>=80 && length<=1024 && cursor+length<=row.length)
      for (let j=0;j<length;j++) {
        const n=row[cursor++]
        check(Number.isInteger(n) && n>=1 && n<=355)
      }
    }
    check(cursor===row.length)
    return row[0]
  })
  check(groups.sort((a,b)=>b-a).slice(0,4).reduce((sum,n)=>sum+n,0)<=1024)
}

export function compileDetector(bytes:Uint8Array,bank:ReferenceBank):Detector {
  const detector=decode(bytes)
  validate(detector,bank)
  return (outputs,strict=false)=>{
    check(Array.isArray(outputs) && outputs.length<=3)
    const accepted=outputs.flatMap(({text,expected_count:n})=>{
      check(typeof text==='string' && text.length<=1024*1024 && Number.isInteger(n) && n>=80 && n<=1024)
      const numbers=parseNumbers(text)
      return numbers.length>=Math.max(80,Math.ceil(n*.55)) ? [numbers.slice(0,n)] : []
    })
    const used_outputs=accepted.length
    const sequence=used_outputs ? sequenceShape(accepted,!!detector.rerank) : null
    if (!sequence?.model_like || strict && used_outputs<3) return {results:[],used_outputs,sequence}
    const scores=rankSharedNumbers(accepted,detector)
    const probabilities=used_outputs===3 ? calibrateRanking(scores,detector) : null
    const results=bank.models.map(({id,display_name,family_name},i)=>({
      model:id,display_name,family_name,score:scores[i],probability:probabilities?.[i]??null,
    })).sort((a,b)=>b.score-a.score)
    return {results,used_outputs,sequence}
  }
}
