// 改编自 Dubias（MIT，见随包声明），版本 10d6bf2。
import { countNumbers, hellingerFeature, orderedBlockFeature } from './features.ts'
import { rerank } from './rerank.ts'
import { positionalDecision, type PositionalHead } from './positional.ts'

type Vector = number[]
type Matrix = Vector[]
type Preprocessing = {mean:Vector;scale:Vector}[]
type FeatureBank = {feature_mean:Vector;feature_scale:Vector;nuisance_basis:Matrix;centroids:Matrix}
export interface SharedDetector {
  schema:'shared-detector-v2'
  source_run:string
  base_sha256:string
  source_reference_sha256:string
  bank_built_at:string
  model_ids:string[]
  response_counts:number[]
  rerank?:Matrix
  rerank_version?:1|2
  calibration_sha256?:string|null
  calibration?:null|{schema:'shared-confidence-v2';method:'ranking-temperature';tau:number;rerank_tau?:number;transition_tau?:number;
    binding:{base_sha256:string;reference_sha256:string;model_ids:string[]};calibration_run:string}
  ranker:{head_params:Preprocessing;full_params:Preprocessing;lda_weights:Matrix;lda_bias:Vector;
    references:Matrix[];bank:{hellinger:FeatureBank;ordered_blocks:FeatureBank & {environment_centroids:Matrix[]}}
    blend:{frequency:number;positional:number};positional:PositionalHead}
}

const dot = (a:Vector,b:Vector) => a.reduce((sum,x,i)=>sum+x*b[i],0)
const mean = (a:Vector) => a.reduce((sum,x)=>sum+x,0)/a.length
const norm = (a:Vector) => {const n=Math.max(Math.sqrt(dot(a,a)),1e-12);return a.map(x=>x/n)}
const z = (a:Vector) => {const m=mean(a),s=Math.max(Math.sqrt(mean(a.map(x=>(x-m)**2))),1e-12);return a.map(x=>(x-m)/s)}
const columnMean = (a:Matrix) => a[0].map((_,i)=>mean(a.map(r=>r[i])))
const median = (a:Vector) => {const v=[...a].sort((x,y)=>x-y),i=Math.floor(v.length/2);return v.length%2?v[i]:(v[i-1]+v[i])/2}
const blocks = (n:Vector):Matrix => [hellingerFeature(countNumbers(n)),orderedBlockFeature(n)]
const transform = (b:Matrix,p:Preprocessing):Vector => b.flatMap((v,j)=>
  norm(v.map((x,i)=>(x-p[j].mean[i])/p[j].scale[i])).map(x=>x*Math.sqrt(j===0?.75:.25)))
const centered = (v:Vector,p:FeatureBank) => v.map((x,i)=>(x-p.feature_mean[i])/p.feature_scale[i])
const subtract = (v:Vector,b:Matrix) => {
  const coefficients=b.map(row=>dot(v,row))
  return v.map((x,i)=>x-b.reduce((sum,row,j)=>sum+coefficients[j]*row[i],0))
}
const referenceNorms=new WeakMap<Matrix,Vector>()
function nearest(x:Vector,references:Matrix):number {
  let norms=referenceNorms.get(references)
  if(!norms){norms=references.map(r=>dot(r,r));referenceNorms.set(references,norms)}
  const xx=dot(x,x)
  return mean(references.map((r,i)=>Math.max(0,xx+norms[i]-2*dot(x,r))).sort((a,b)=>a-b).slice(0,7))
}
function baseline(b:Matrix,bank:SharedDetector['ranker']['bank']):Vector {
  const h=bank.hellinger,o=bank.ordered_blocks
  const hUnit=norm(subtract(centered(b[0],h),h.nuisance_basis))
  const marginal=h.centroids.map(row=>dot(hUnit,row))
  const oCentered=centered(b[1],o),raw=norm(oCentered),projected=norm(subtract(oCentered,o.nuisance_basis))
  const templates=o.centroids.map((_,i)=>Math.max(...o.environment_centroids.map(rows=>dot(raw,rows[i]))))
  const nuisance=o.centroids.map(row=>dot(projected,row))
  const tz=z(templates),nz=z(nuisance),ordered=z(tz.map((v,i)=>.5*v+.5*nz[i])),mz=z(marginal)
  return mz.map((v,i)=>.5*v+.5*ordered[i])
}

function rankingTemperature(artifact:SharedDetector) {
  const head=artifact.calibration
  if (!artifact.rerank) return head?.tau
  return artifact.rerank_version===2 ? head?.transition_tau : head?.rerank_tau
}

export function calibrateRanking(ranking:Vector,artifact:SharedDetector):Vector|null {
  const head=artifact.calibration,binding=head?.binding
  const tau=rankingTemperature(artifact)
  if(tau===undefined || !head || !binding || head.schema!=='shared-confidence-v2' || head.method!=='ranking-temperature' ||
    !Number.isFinite(tau) || tau<.001 || tau>1000 ||
    binding.base_sha256!==artifact.base_sha256 || binding.reference_sha256!==artifact.source_reference_sha256 ||
    binding.model_ids.length!==ranking.length || ranking.length!==artifact.model_ids.length || !ranking.every(Number.isFinite) ||
    !binding.model_ids.every((id,i)=>id===artifact.model_ids[i]))return null
  const logits=ranking.map(score=>tau*score)
  const maximum=Math.max(...logits),weights=logits.map(value=>Math.exp(value-maximum)),sum=weights.reduce((a,b)=>a+b,0)
  return weights.map(value=>value/sum)
}

export function rankSharedNumbers(numbers:Matrix,artifact:SharedDetector):Vector {
  const scores=baseRanking(numbers,artifact.ranker)
  return artifact.rerank?rerank(scores,numbers,artifact.rerank,artifact.rerank_version??1):scores
}

function baseRanking(numbers:Matrix,a:SharedDetector['ranker']):Vector {
  const full=numbers.map(blocks)
  const ax=full.map(b=>transform(b,a.full_params))
  const lda=numbers.map(n=>{
    const x=transform(blocks(n.slice(0,128)),a.head_params)
    return z(a.lda_weights.map((row,i)=>dot(row,x)+a.lda_bias[i]))
  })
  const l=z(columnMean(lda)),near=z(a.references.map(ref=>median(ax.map(x=>-nearest(x,ref)))))
  const base=z(columnMean(full.map(b=>baseline(b,a.bank))))
  const frequency=z(l.map((x,i)=>.5*x+.25*near[i]+.25*base[i]))
  const positional=z(columnMean(numbers.map(n=>z(positionalDecision(n,a.positional)))))
  const ranking=frequency.map((x,i)=>a.blend.frequency*x+a.blend.positional*positional[i])
  if(!ranking.every(Number.isFinite))throw new Error('ranking')
  return ranking
}

const SEQUENCE_LIMITS={autocorrelation:-.23,small_step_share:.05,nearby_pair_share:.07,rerank_nearby_share:.08}

function nearbyPairShare(numbers:Vector):number {
  let close=0, pairs=0
  for(let lag=1;lag<=3;lag++) {
    for(let i=lag;i<numbers.length;i++) {
      if(Math.abs(numbers[i]-numbers[i-lag])<=20)close++
      pairs++
    }
  }
  return close/pairs
}

export function sequenceShape(numbers:Matrix,hasRerank:boolean) {
  const shapes=numbers.map(n=>{
    const m=mean(n),variance=mean(n.map(x=>(x-m)**2)),steps=n.slice(1).map((x,i)=>x-n[i])
    return {autocorrelation:variance?mean(steps.map((_,i)=>(n[i+1]-m)*(n[i]-m)))/variance:1,
      small_step_share:mean(steps.map(d=>Math.abs(d)<=20?1:0))}
  })
  const autocorrelation=median(shapes.map(s=>s.autocorrelation)),small_step_share=median(shapes.map(s=>s.small_step_share))
  return {autocorrelation,small_step_share,
    model_like:autocorrelation<=SEQUENCE_LIMITS.autocorrelation || small_step_share<=SEQUENCE_LIMITS.small_step_share ||
      median(numbers.map(nearbyPairShare))<=(hasRerank?SEQUENCE_LIMITS.rerank_nearby_share:SEQUENCE_LIMITS.nearby_pair_share)}
}
