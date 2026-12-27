import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compileDetector, generateChallenges, parseNumbers } from '../server/fingerprint/core.ts'
import { rerank } from '../server/fingerprint/dubias/rerank.ts'

const bank={
  built_at:'2026-01-01T00:00:00Z', reference_sha256:'source',
  models:['a','b'].map(id=>({id,display_name:id,family:id,family_name:id,response_count:1})),
}

function fixture() {
  // 用两个合成候选覆盖 v2 数据布局，避免在测试包内保存完整指纹库。
  const values:number[]=[]
  const vec=(n:number,value=0)=>{
    const $f32=values.length
    for(let i=0;i<n;i++) values.push(value)
    return {$f32,n}
  }
  const params=(n:number)=>({mean:vec(n),scale:vec(n,1)})
  const rows=(n:number)=>[vec(n,1),vec(n,-1)]
  const feature=(n:number)=>({feature_mean:vec(n),feature_scale:vec(n,1),nuisance_basis:[],centroids:rows(n)})
  const model_ids=bank.models.map(m=>m.id)
  const header=Buffer.from(JSON.stringify({
    schema:'shared-detector-v2',bank_built_at:bank.built_at,model_ids,response_counts:vec(2,1),
    source_reference_sha256:'source',base_sha256:'base',
    calibration:{schema:'shared-confidence-v2',method:'ranking-temperature',tau:1,
      binding:{base_sha256:'base',reference_sha256:'source',model_ids}},
    ranker:{
      head_params:[355,74].map(params),full_params:[355,74].map(params),
      lda_weights:rows(429),lda_bias:vec(2),references:[[vec(429,1)],[vec(429,-1)]],
      bank:{hellinger:feature(355),ordered_blocks:{...feature(74),environment_centroids:[rows(74)]}},
      blend:{frequency:1,positional:0},
      positional:{params:[355,74,102,220].map(params),weights:rows(751),bias:vec(2)},
    },
  }))
  const offset=Math.ceil((header.length+4)/4)*4
  const bytes=Buffer.alloc(offset+4*values.length)
  bytes.writeUInt32LE(header.length)
  bytes.set(header,4)
  const scratch=Buffer.alloc(4)
  values.forEach((n,i)=>{
    scratch.writeFloatLE(n)
    for(let j=0;j<4;j++) bytes[offset+values.length*j+i]=scratch[j]
  })
  return bytes
}

test('each batch uses three distinct challenge lengths and parses the longest uninterrupted in-range run',()=>{
  const challenges=generateChallenges()
  assert.equal(challenges.length,3)
  assert.equal(new Set(challenges.map(c=>c.id)).size,3)
  assert.equal(new Set(challenges.map(c=>c.expected_count)).size,3)
  for(const c of challenges) {
    assert.ok(c.expected_count>=292 && c.expected_count<=332)
    assert.ok(c.prompt.includes(String(c.expected_count)) && c.prompt.includes('355'))
  }
  assert.deepEqual(parseNumbers('300 integers: 123、0001，0 355 356\n42 end 100'),[123,1,355,42])
  assert.deepEqual(parseNumbers('中12，13文14 15'),[12,13])
})

test('two valid samples rank without confidence, a complete set is calibrated, and sorted runs are rejected',()=>{
  const score=compileDetector(fixture(),bank)
  const row=(n:number)=>({text:Array.from({length:n},(_,i)=>1+i%2*201).join(','),expected_count:300})
  const short=row(164),ok=row(165)
  const partial=score([ok,short,ok])
  assert.equal(partial.used_outputs,2)
  assert.deepEqual(partial.results.map(r=>r.probability),[null,null])
  assert.equal(score([ok,short,ok],true).results.length,0)
  const complete=score([ok,ok,ok])
  assert.equal(complete.results[0].model,'a')
  assert.equal(complete.used_outputs,3)
  assert.ok(Math.abs(complete.results[0].probability!-1/(1+Math.exp(-2)))<1e-10)
  assert.deepEqual(score([row(400),row(400),row(400)]),score([row(300),row(300),row(300)]))
  const increasing={...ok,text:Array.from({length:300},(_,i)=>i+1).join(' ')}
  const rejected=score([increasing,increasing,increasing])
  assert.equal(rejected.sequence?.model_like,false)
  assert.deepEqual(rejected.results,[])
})

test('the bundled Dubias transition scorer accepts complete numeric triples only',()=>{
  const seq=(k:number)=>Array.from({length:96},(_,i)=>1+(i*83+k*107+i*k*13+i*i*2)%355)
  const refs=[0,5].map(k=>[1,...[0,1,2].flatMap(m=>[96,...seq(m+k)])])
  const answers=[seq(3),seq(4),seq(9)]
  const ranked=rerank([1,-1],answers,refs,2)
  assert.ok(Math.abs(ranked[0]-1.0011779247921588)<1e-9)
  assert.deepEqual(rerank([1,-1],answers.slice(1),refs,2),[1,-1])
})

test('malformed or mismatched model data cannot initialize a detector',()=>{
  const b=fixture()
  const corrupt=Buffer.from(b)
  corrupt.writeUInt32LE(0xffffffff)
  const overlap=Buffer.from(b)
  overlap[overlap.indexOf('"$f32":0')+7]='1'.charCodeAt(0)
  for(const broken of [corrupt,overlap,b.subarray(0,b.length-4),b.subarray(1)]) {
    assert.throws(()=>compileDetector(broken,bank))
  }
  for(const change of [{built_at:'other'},{reference_sha256:'other'},{models:bank.models.slice().reverse()}]) {
    assert.throws(()=>compileDetector(b,{...bank,...change}))
  }
})
