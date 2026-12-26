import { benchmarks, trends, type Benchmark, type Benchmarks, type Trends } from '../../shared/benchmarks.ts'

type Row = Record<string, unknown>
type Task = Benchmark['tests'][number]['task']
const baseWeights = { combined:60, pompeii:45, pelican:22.5, candy:22.5 }
const tasks:Task[] = ['combined','pompeii','pelican','candy','nailong']
const fourProtocol = 'codex-four-weighted-150-v2'

function row(input:unknown):Row {
  return input && typeof input==='object' && !Array.isArray(input) ? input as Row : {}
}

function rows(input:unknown, max=128) {
  return Array.isArray(input) ? input.slice(0,max).map(row) : []
}

function text(input:unknown, max:number) {
  if (typeof input!=='string') return
  const clean = input.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim()
  return clean ? clean.slice(0,max) : undefined
}

function translated(input:unknown,max:number) {
  const zh=text(row(input).zh,max)
  const en=text(row(input).en,max)
  if (zh || en) return {zh:zh??en!,en:en??zh!}
}

function tag(input:unknown) {
  if (typeof input==='string' && /^[a-z0-9][a-z0-9.-]{0,95}$/i.test(input)) return input
}

function value(input:unknown,max=Number.MAX_SAFE_INTEGER) {
  if (typeof input==='number' && input>=0 && input<=max) return input
}

function timestamp(input:unknown) {
  if (typeof input!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(input)) return
  const at=Date.parse(input)
  if (at>0) return at
}

function scripts(html:string) {
  const map=new Map<string,Row>()
  const pattern=/<script\b([^>]{0,384})>/gi
  for (const match of html.matchAll(pattern)) {
    const attrs=match[1]
    if (!/\stype\s*=\s*["']application\/json["']/i.test(attrs)) continue
    const id=/\sid\s*=\s*["'](home-overview-data|codex-five-task-trend)["']/.exec(attrs)?.[1] ??
      /\s(data-(?:mtr|nailong|pm|two-task)-payload)(?=\s|=|$)/.exec(attrs)?.[1]
    if (!id || map.has(id)) continue
    const start=match.index+match[0].length
    const end=html.indexOf('</script>',start)
    if (end<=start || end-start>900_000) continue
    try { map.set(id,row(JSON.parse(html.slice(start,end)))) } catch {}
  }
  return (key:string)=>map.get(key)??{}
}

function byTier(input:unknown) {
  const items=new Map<string,Row>()
  for (const item of rows(input)) {
    const model=tag(item.model), effort=tag(item.effort)
    if (model && effort) items.set(model+'/'+effort,item)
  }
  return items
}

function newsLink(input:unknown) {
  if (typeof input!=='string' || input.length>1024) return
  const url=input.split(/[?#]/,1)[0]
  if (/^https:\/\/x\.com\/[a-zA-Z0-9_]{1,32}\/status\/\d{1,24}$/.test(url) ||
      /^https:\/\/github\.com\/openai\/codex\/releases\/tag\/[\w.-]+$/.test(url) ||
      /^https:\/\/(?:(?:www|developers|help|platform)\.)?openai\.com\/[\w.\/-]*$/.test(url)) return url
}

function news(overview:Row) {
  const items=new Map<string,Benchmarks['news'][number]>()
  const recent=rows(overview.news,20).flatMap(story=>rows(story.items,8))
  for (const [featured,list] of [[true,rows(overview.news_featured,12)],[false,recent]] as const) {
    for (const item of list) {
      const at=timestamp(item.published_at)
      const title=translated(item.title,180)
      if (!at || !title || item.reviewed===false) continue
      const url=newsLink(item.source_url)
      const key=url??title.en+at
      if (!items.has(key)) items.set(key,{at,title,featured,url,summary:translated(item.summary,380)})
    }
  }
  return [...items.values()].sort((a,b)=>b.at-a.at).slice(0,24)
}

function tradeoff(item:Row,frontiers:Row):Benchmark['four'] {
  const metrics=row(item.chart_metrics)
  const score=value(item.score150,150)
  if (score===undefined) return
  const frontier=(['cost','time','composite'] as const).filter(key=>{
    const group=frontiers[key]
    return typeof item.id==='string' && Array.isArray(group) && group.includes(item.id)
  })
  return {score,frontier,cost:value(metrics.api_equivalent_usd_per_task),
    minutes:value(metrics.end_to_end_minutes_per_task),composite:value(metrics.composite_cost_index)}
}

function breakdown(weights:Row,trade:Row,base:Row,pompeii:Row,fifth:Row) {
  const grades=row(trade.parts)
  return tasks.flatMap(task=>{
    const weight=value(weights[task],150)
    if (!weight) return []
    const data=task==='nailong'?row(fifth.metrics):task==='pompeii'?pompeii:row(base[task])
    const unit=task==='candy' || task==='pompeii'
    const grade=task==='nailong'?value(row(fifth.grades).nailong,100):value(grades[task],unit?1:100)
    if (grade===undefined) return []
    const percent=unit?grade*100:grade
    return [{task,weight,percent,cost:value(data.cost_usd),seconds:value(data.model_elapsed_seconds??data.elapsed_seconds)}]
  })
}

export function parseBenchmarks(html:string):Benchmarks {
  const get=scripts(html)
  const overview=get('home-overview-data')
  const scores=row(overview.scores)
  const five=get('codex-five-task-trend')
  const trade=get('data-mtr-payload')
  const nailong=row(overview.nailong)
  const hasFive=!!scores.round_id && (nailong.published===true || scores.round_id===five.round_id)
  const sameFive=hasFive && scores.round_id===five.round_id
  // 四题榜的费用与时间是单题均值，不能替代五题总费用或总耗时。
  const sameFour=trade.protocol===fourProtocol && !!trade.round_id && trade.round_id===(hasFive?nailong.parent:scores.round_id)
  const comparison=byTier(sameFour?trade.rows:undefined)
  const pm=get('data-pm-payload')
  const pompeii=byTier(sameFour && pm.round_id===trade.round_id?pm.rows:undefined)
  const base=byTier(sameFour?get('data-two-task-payload').rows:undefined)
  const fifth=byTier(sameFive?get('data-nailong-payload').rows:undefined)
  const picks=new Set(sameFive && Array.isArray(five.frontier_picks)?
    five.frontier_picks.slice(0,128).flatMap(pair=>Array.isArray(pair) && tag(pair[0]) && tag(pair[1])?[pair[0]+'/'+pair[1]]:[]):[])
  const weights=hasFive?(sameFive?row(five.weights):{}):baseWeights
  const board:Benchmark[]=[]
  for (const [key,entry] of byTier(scores.rows)) {
    const score=value(entry.score150,150)
    if (score===undefined) continue
    const [model,effort]=key.split('/')
    const four=comparison.get(key)??{}
    board.push({model,effort,score,cost:value(entry.cost_usd),seconds:value(entry.model_elapsed_seconds),
      average:value(row(row(overview.model_score_means)[model]).average,150),pick:picks.has(key),
      four:tradeoff(four,row(trade.full_cohort_frontiers)),
      tests:breakdown(weights,four,base.get(key)??{},pompeii.get(key)??{},fifth.get(key)??{}),
    })
  }
  const interval=row(scores.author_test_interval)
  return benchmarks.parse({
    tasks:hasFive?5:4,rows:board.sort((a,b)=>b.score-a.score),
    startedAt:timestamp(interval.started_at)??(sameFive?timestamp(five.started_at):undefined),
    at:timestamp(interval.completed_at)??(sameFive?timestamp(five.completed_at):undefined),
    note:translated(overview.iq_task_set_note,240),news:news(overview),
    recommendations:rows(overview.recommendations,16).flatMap(item=>{
      const title=text(item.title,96), model=text(item.recommendation,180)
      return title && model ? [{title,model}] : []
    }),
  })
}

export function parseTrends(input:unknown):Trends {
  const raw=row(input)
  const batches=Array.isArray(raw.batches)?raw.batches.slice(-100).map(row):[]
  // 按完整批次截取，避免手机接收过大的历史数据，或出现半个批次缺档的假象。
  let count=0
  for (let i=batches.length-1;i>=0;i--) {
    const points=batches[i].points
    if (Array.isArray(points)) count+=Math.min(points.length,128)
    if (count>5000) {
      batches.splice(0,i+1)
      break
    }
  }
  const grouped=new Map<string,Trends['series'][number]>()
  const previous=new Map<string,{index:number;compatibility:unknown}>()
  for (const [index,batch] of batches.entries()) {
    if (batch.protocol!==fourProtocol || batch.score_max!==150) continue
    for (const [key,entry] of byTier(batch.points)) {
      const at=timestamp(entry.completed_at)??timestamp(batch.completed_at)
      const score=value(entry.score,150)
      if (!at || score===undefined) continue
      const [model,effort]=key.split('/')
      if (!grouped.has(key)) {
        if (grouped.size>=128) continue
        grouped.set(key,{model,effort,points:[]})
      }
      const series=grouped.get(key)!
      const last=series.points.at(-1)
      if (last && last[0]>=at) continue
      const before=previous.get(key)
      const connected=before?.index===index-1 && before.compatibility && before.compatibility===batch.compatibility_key
      const segment=last?last[2]+(connected?0:1):0
      series.points.push([at,Math.round(score*100)/100,segment])
      previous.set(key,{index,compatibility:batch.compatibility_key})
    }
  }
  return trends.parse({series:[...grouped.values()]})
}
