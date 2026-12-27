import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtemp} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {FingerprintBank} from '../server/fingerprint/bank.ts'
import type {dubiasFile} from '../server/proxy.ts'

const a='a'.repeat(40), b='b'.repeat(40), c='c'.repeat(40)
const signal=new AbortController().signal
const json=(value:unknown)=>Buffer.from(JSON.stringify(value))
function blob(path:string,data:Buffer) {
  const sha=createHash('sha1').update('blob '+data.length+'\0').update(data).digest('hex')
  return {type:'blob',path,size:data.length,sha}
}
async function fixture() {
  const root=await mkdtemp(join(tmpdir(),'console-fingerprint-'))
  const remote={head:a,proxy:true,bad:'',fetches:[] as string[],abort:undefined as AbortController|undefined}
  const file:typeof dubiasFile=async(key,sha,proxy)=>{
    assert.equal(proxy.port,7777)
    remote.fetches.push(key+':'+sha)
    if (key==='revision') return Buffer.from(remote.head+'\n')
    const bank=json({
      schema:'robust-number-fingerprint-bank',built_at:'2026-01-01T00:00:00Z',reference_sha256:'1'.repeat(64),
      models:['alpha','beta'].map(id=>({id,display_name:id,family:id,family_name:id,response_count:50})),
    })
    const detector=Buffer.from(remote.bad==='compile'?'broken':sha)
    if (key==='tree') return json({truncated:remote.bad==='truncated',tree:[
      blob('data/unified_bank.json',bank),blob('data/shared_detector.bin',detector),
    ]})
    if (key==='bank') return bank
    remote.abort?.abort()
    if (remote.bad==='network') throw Error('unavailable')
    return remote.bad==='hash'?Buffer.alloc(detector.length):detector
  }
  const open=()=>new FingerprintBank(root,{
    proxy:async()=>remote.proxy?{host:'127.0.0.1',port:7777}:null,
    file,compile:(bytes)=>{
      if (Buffer.from(bytes).toString()==='broken') throw Error('mismatch')
      return ()=>({results:[],used_outputs:0,sequence:null})
    },
  })
  return {root,open,remote}
}

test('only an explicit update fetches the bank, pins both downloads and coalesces concurrent checks',async()=>{
  const {open,remote}=await fixture()
  const bank=open()
  assert.equal(await bank.info(),undefined)
  await assert.rejects(bank.load(),/missingBank/)
  await assert.rejects(bank.load('../untrusted'),/missingBank/)
  remote.proxy=false
  await assert.rejects(bank.update(false,signal),/proxy/)
  assert.deepEqual(remote.fetches,[])
  remote.proxy=true
  const [fresh,together]=await Promise.all([bank.update(false,signal),bank.update(false,signal)])
  assert.deepEqual(fresh,together)
  assert.equal(fresh.samples,100)
  assert.deepEqual(fresh.models,['alpha','beta'])
  assert.deepEqual(remote.fetches,['revision:','tree:'+a,'bank:'+a,'detector:'+a])
  remote.fetches=[]
  assert.deepEqual((await open().load()).info,fresh)
  await open().update(false,signal)
  assert.deepEqual(remote.fetches,['revision:','tree:'+a])
  await open().update(true,signal)
  assert.equal(remote.fetches.at(-1),'detector:'+a)
})

test('retries retain the original detector after upgrades, including reloading an evicted version',async()=>{
  const {open,remote}=await fixture()
  for (const head of [a,b,c]) {
    remote.head=head
    await open().update(false,signal)
  }
  remote.fetches=[]
  const bank=open()
  assert.equal((await bank.load(b)).info.version,b)
  assert.deepEqual(remote.fetches,[])
  assert.equal((await bank.load(a)).info.version,a)
  assert.deepEqual(remote.fetches,['tree:'+a,'bank:'+a,'detector:'+a])
  assert.equal((await bank.load()).info.version,c)
  assert.equal((await open().info())?.version,c)
  remote.proxy=false
  assert.equal((await open().load(a)).info.version,a)
  assert.equal((await open().load(b)).info.version,b)
})

test('a failed, cancelled or incompatible update never replaces a working detector',async()=>{
  const {open,remote}=await fixture()
  const bank=open()
  const good=await bank.update(false,signal)
  remote.head=b
  for (const bad of ['network','truncated','hash','compile']) {
    remote.bad=bad
    await assert.rejects(bank.update(true,signal),bad==='network'?/download/:/invalidBank/)
    assert.deepEqual((await open().load()).info,good)
  }
  remote.bad=''
  remote.abort=new AbortController()
  await assert.rejects(bank.update(true,remote.abort.signal),{name:'AbortError'})
  assert.deepEqual((await open().load()).info,good)
})

test('an intact manifest cannot conceal corrupt cached detector bytes; the next update repairs the cache',async()=>{
  const {root,open,remote}=await fixture()
  await open().update(false,signal)
  const db=new DatabaseSync(join(root,'fingerprint-bank.sqlite'))
  try {db.exec('UPDATE banks SET binary=zeroblob(40)')} finally {db.close()}
  const fresh=open()
  await assert.rejects(fresh.load(),/invalidBank/)
  remote.fetches=[]
  await fresh.update(false,signal)
  assert.equal(remote.fetches.at(-1),'detector:'+a)
  assert.equal((await open().load()).info.version,a)
})
