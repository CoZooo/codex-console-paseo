import { pricingKey, standardPrice, estimate } from '../../shared/pricing.ts'
import type { Point, Usage } from './types.ts'

export type Segment = {start:Point; end:Point; first:number; next:number; active:boolean}
const minute = 60000
const grace = 5*minute

function began(r:Usage) {
  return r.startedAt && r.startedAt<=r.at && r.startedAt>r.at-3600000 ? r.startedAt : r.at
}

function append(spans:Segment[],item:Segment) {
  const last=spans.at(-1)
  if (last && last.active===item.active && last.next===item.first) {
    last.end=item.end
    last.next=item.next
  } else spans.push({...item})
}

function median(values:number[]) {
  const sorted=values.slice().sort((a,b)=>a-b)
  const m=Math.floor(sorted.length/2)
  return (sorted[m]+sorted[sorted.length-1-m])/2
}

function profile(rows:Usage[],span:Segment) {
  const delta=span.end.used-span.start.used
  if (!span.active || delta<2 || span.first===span.next) return
  let work=0, input=0, output=0, cached=0, long=0
  const firstKey=pricingKey(rows[span.first].model)
  const standard=standardPrice(firstKey)
  for(let i=span.first;i<span.next;i++) {
    const row=rows[i]
    if (pricingKey(row.model)!==firstKey) return
    input+=row.input
    output+=row.output
    cached+=row.cached
    if(standard?.longContextThreshold && row.input>standard.longContextThreshold) long+=row.input
    work+=estimate(row,{})??(row.input+row.output)
  }
  if(!work)return
  // 仅比较本账号同周期的同类负载。用户设置的美元价格不参与异常检测。
  const key=[firstKey,Math.round(cached/Math.max(1,input)*10),
    Math.round(long/Math.max(1,input)*4),Math.round(10*output/(input+output))].join(':')
  return {key,ratio:work/delta,delta}
}

function rejectSpikes(blocks:Segment[],rows:Usage[]) {
  const samples=blocks.map(span=>profile(rows,span))
  const groups=new Map<string,number[]>()
  for(const sample of samples) {
    if(!sample)continue
    const list=groups.get(sample.key)??[]
    list.push(sample.ratio)
    groups.set(sample.key,list)
  }
  const floors=new Map<string,number>()
  for(const [key,peers] of groups) {
    if(peers.length<5)continue
    const center=median(peers)
    const spread=median(peers.map(n=>Math.abs(n-center)))
    floors.set(key,center-Math.max(center/2,3*1.4826*spread))
  }
  for(let i=0;i<samples.length;i++) {
    const sample=samples[i]
    if(!sample)continue
    // 整数读数允许一个百分点的舍入差。跳变区间同时排除用量与额度，不能只减分母。
    if(sample.ratio*sample.delta/(sample.delta-1)<(floors.get(sample.key)??0)) blocks[i].active=false
  }
}

export function segments(points:Point[],rows:Usage[]) {
  const intervals:Segment[]=[]
  let next=0
  while (next<rows.length && (rows[next].at<points[0].at ||
    (points[0].used>0 && rows[next].at===points[0].at))) next++
  const pending:number[]=new Array(rows.length+1)
  pending[rows.length]=Infinity
  for(let i=rows.length-1;i>=0;i--)pending[i]=Math.min(pending[i+1],began(rows[i]))

  for(let i=1;i<points.length;i++){
    const start=points[i-1], end=points[i]
    const first=next
    while(next<rows.length && rows[next].at<=end.at)next++
    const delta=end.used-start.used
    const span=end.at-start.at
    const inFlight=pending[next]<end.at
    const delay=first>0?end.at-rows[first-1].at:Infinity
    const refund=delta<0 && delay<=grace
    const near=delay<=minute || pending[next]<=end.at+minute
    let active=first!==next || inFlight || refund || (span<=grace && near && delta<=1)
    if (active && delta>0 && !inFlight && first!==next) {
      const lag=began(rows[first])-start.at
      if(lag>grace && ((first===0 && start.used>0) || lag>span/2))active=false
    }
    intervals.push({start,end,first,next,active})
  }

  // 快照可能连续多次仍是同一百分比。一直累计到出现可比较的变化，并跨过在途请求和短时返还。
  const blocks:Segment[]=[]
  for(let i=0;i<intervals.length;i++){
    const item=intervals[i]
    const prev=blocks.at(-1)
    if(prev && prev.active && item.active && (prev.end.used-prev.start.used<2 ||
      item.end.used<=item.start.used || pending[item.first]<item.start.at ||
      intervals[i+1]?.end.used<item.end.used)){
      prev.end=item.end
      prev.next=item.next
    }else blocks.push({...item})
  }
  rejectSpikes(blocks,rows)
  const result:Segment[]=[]
  for(const block of blocks)append(result,block)
  return result
}
