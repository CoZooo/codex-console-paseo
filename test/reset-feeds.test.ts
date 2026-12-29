import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mergeEvents, parseFeed } from '../server/resets/feeds.ts'

const at = '2026-05-02T23:00:00Z'
const target = '2026-05-03T16:00:00Z'
const url = 'https://x.com/example/status/101'
const post = {id:'101', text:'One reset landed; another is scheduled.', announced_at:at, reset_type:'regular', source:{url}}
const plan = {...post, scheduled_for:target, status:'scheduled'}
const signal = {tweet_id:'101', at, summary:post.text, url, signal_type:'dated_commitment', reset_type:'global',
  window:{target_at:target,target_kind:'deadline'}, score:{value:92}, delivery_destination:'alerts'}
const outlook = {updated_at:at, probabilities:{rounded_24h:12, raw_48h:0.231}, display_signal:signal}

test('one announcement can confirm a reset and announce another, with one copy of each across sources', () => {
  const items = [
    parseFeed('status', {data:{latest_reset:post, scheduled_reset:plan, stats:{total:12}}}),
    parseFeed('resets', {data:[post]}),
    parseFeed('forecast', {reset_outlook:outlook}),
    parseFeed('timeline', {events:[{...post,url,group:'reset',confirmed:false}]}),
    parseFeed('feed', {tweets:[{id:'101',url,at,text:post.text,kind:'candidate'}]}),
  ].flatMap(part => part.events)
  for (const input of [items, [...items].reverse()]) {
    const events = mergeEvents(input)
    assert.equal(events.length,2)
    assert.equal(events.find(e=>e.kind==='regular')?.confirmed,true)
    const next = events.find(e=>e.kind==='scheduled')
    assert.equal(next?.target,Date.parse(target))
    assert.equal(next?.confirmed,false)
    assert.equal(next?.score,92)
    assert.equal(next?.sources.length,2)
    assert.equal(new Set(events.map(e=>e.id)).size,2)
  }
})

test('joint forecast baseline, dated promises and watch scores are distinct', () => {
  const result = parseFeed('forecast', {reset_outlook:outlook, probabilities:{rounded_24h:85}, latest_alert:{
    id:'101',source_at:at,kind:'watch',state:'active',summary:post.text,window:signal.window,
  }})
  assert.equal(result.forecast?.p24,12)
  assert.equal(result.forecast?.p48,23)
  assert.equal(result.forecast?.signal,92)
  assert.deepEqual(result.events.map(event=>event.kind),['scheduled'])
  for (const change of [{signal_type:'hint'}, {reset_type:'banked'}, {active:false}, {window:{end_at:target}}, {window:{target_at:target,target_kind:'estimate'}}]) {
    const parsed=parseFeed('forecast',{reset_outlook:{...outlook,display_signal:{...signal,...change}}})
    assert.equal(parsed.events.some(e=>e.kind==='scheduled' || e.kind==='regular'),false)
  }
  const watch = parseFeed('status', {data:{stats:{total:0},active_watch:{
    observed_at:at,expires_at:target,text:'Possible reset',level:'strong',reset_chance_percent:70,
  }}})
  assert.equal(watch.events[0].kind,'watch')
  assert.equal(watch.events[0].target,undefined)
  assert.equal(watch.events[0].score,70)
})

test('two explicit schedule records in one post survive; the last millisecond and the next minute agree',()=>{
  const later='2026-05-03T21:00:00Z'
  const rows=parseFeed('resets',{data:[
    {...plan,id:'first'},{...plan,id:'second',scheduled_for:later},
    {...plan,id:'invalid',status:'cancelled'},
  ]})
  const forecast=parseFeed('forecast',{reset_outlook:{...outlook,display_signal:{
    ...signal,window:{...signal.window,target_at:'2026-05-03T15:59:59.999Z'},
  }}})
  const events=mergeEvents([...rows.events,...forecast.events])
  assert.equal(events.length,2)
  assert.deepEqual(events.map(e=>e.target).sort(),[Date.parse(target),Date.parse(later)])
  assert.equal(events.find(e=>e.target===Date.parse(target))?.sources.length,2)
  assert.ok(events.every(e=>e.kind==='scheduled'))
})

test('distinct confirmations from the same day survive a shared announcement; near-simultaneous cross-site reports merge',()=>{
  const a=parseFeed('resets',{data:[post]}).events
  const b=parseFeed('timeline',{events:[
    {...post,id:'event',url,group:'reset',confirmed:true,observed_at:'2026-05-03T08:30:00Z'},
    {...post,id:'near',url:'https://x.com/example/status/102',group:'reset',confirmed:true,observed_at:'2026-05-02T23:01:00Z'},
  ]}).events
  for (const events of [mergeEvents([...a,...b]),mergeEvents([...b,...a])]) {
    assert.equal(events.length,2)
    assert.equal(events[1].sources.length,2)
    assert.ok(events[0].at>events[1].at)
    assert.notEqual(events[0].id,events[1].id)
  }
})

test('withdrawn or superseded watches and elapsed windows do not fabricate an executed reset', () => {
  const alert = {id:'101',source_at:at,kind:'watch',state:'withdrawn',summary:post.text}
  const canceled = parseFeed('forecast',{reset_outlook:outlook,latest_alert:alert})
  assert.equal(canceled.events.length,0)
  const elapsed = parseFeed('status',{data:{stats:{total:0},scheduled_reset:plan}})
  assert.equal(elapsed.events[0].kind,'scheduled')
  assert.equal(elapsed.events[0].confirmed,false)
  const confirmed = parseFeed('forecast',{
    reset_outlook:{...outlook,display_signal:null},
    latest_alert:{...alert,state:'active',kind:'reset'},
  })
  assert.equal(confirmed.events[0].kind,'regular')
  assert.equal(confirmed.events[0].confirmed,true)
})

test('previews and banked announcements do not count as executed resets', () => {
  const row = {...post,group:'reset',scope:'global'}
  const {events} = parseFeed('timeline',{events:[
    {...row,id:'1',confirmed:true,preview:true},
    {...row,id:'2',confirmed:false,announcement_state:'announced'},
    {...row,id:'3',confirmed:true,reset_kind:'banked',group:'credits',banked_state:'announced'},
    {...row,id:'4',confirmed:true,reset_kind:'banked',group:'credits',banked_state:'available'},
    {...row,id:'5',confirmed:true,observed_at:target},
    {...row,id:'6',confirmed:true,scope:'private'},
    {...row,id:'7',confirmed:true,group:'credits'},
    {...row,id:'8',confirmed:true,group:'credits',reset_kind:'banked',preview:true,banked_state:'available'},
    {...row,id:'9',confirmed:true,preview:true,observation_result:'reset_observed'},
    {...row,id:'10',confirmed:true,banked_grant:true,banked_state:'available'},
  ].map(({source,...event})=>event)})
  assert.deepEqual(events.filter(e=>e.kind==='regular').map(e=>e.at),[Date.parse(target)])
  assert.deepEqual(events.filter(e=>e.kind==='banked').map(e=>e.confirmed),[false,true,false,true])
  assert.equal(events.filter(e=>e.kind==='credit').length,1)
})

test('stale responses are marked and a private reset is not a global event',()=>{
  const alert={id:'101',source_at:at,kind:'reset',state:'active',summary:'Private reset',scope:'private'}
  const data=parseFeed('forecast',{reset_outlook:{...outlook,display_signal:null},latest_alert:alert,stale:true})
  assert.equal(data.stale,true)
  assert.equal(data.events.length,0)
  assert.equal(parseFeed('timeline',{events:[],stale:true}).stale,true)
  assert.equal(parseFeed('status',{data:{stats:{total:2}},meta:{stale:true}}).stale,true)
})

test('observed reset uses the source post identity; untrusted links and control characters are not forwarded', () => {
  const events = parseFeed('resets',{data:[
    {...post,id:'observed-101',source:{type:'observed',url:url+'?ref=test'}},post,
    {...post,id:'102',source:{url:'https://x.com.evil.example/example/status/102'},text:'\u202e'+'a'.repeat(2500)},
    {...post,id:'103',announced_at:'invalid'},
  ]}).events
  const merged = mergeEvents(events)
  assert.equal(merged.length,2)
  assert.equal(merged[0].url,url)
  assert.equal(merged[1].url,undefined)
  assert.ok(merged[1].text.length<=600 && !merged[1].text.includes('\u202e'))
})

test('only Codex incidents and safe status links appear; malformed feeds fail closed', () => {
  const incident = {id:'test',started_at:at,name:'Example',source_url:'https://status.openai.com/incidents/test'}
  const {service,stale} = parseFeed('service',{checked_at:at,stale:true,current:{codex:'operational'},incidents:[
    incident,{...incident,id:'older',source_url:'javascript:alert(1)'},{...incident,codex_related:false},
  ]})
  assert.ok(stale)
  assert.deepEqual(service?.incidents.map(e=>e.url),[incident.source_url,undefined])
  for (const key of ['resets','status','feed','service','forecast','timeline'] as const) {
    assert.throws(()=>parseFeed(key,{error:true}))
  }
})

test('global-only and joint forecasts keep separate intervals and count only distinct past observations',()=>{
  const earlier='2026-05-01T11:00:00Z'
  const source={reset_outlook:{...outlook,history_times_utc:[target,at,'bad',earlier,at],
    history:{global:1,banked:1},wait_comparison:{sample:4,median_days:3.4}},
    probabilities:{raw_24h:.036,rounded_48h:19},wait_comparison:{sample:8,median_days:7.1}}
  const f=parseFeed('forecast',source).forecast!
  assert.deepEqual([f.global24,f.global48,f.p24,f.p48],[4,19,12,23])
  assert.deepEqual(f.history,[Date.parse(earlier),Date.parse(at)])
  assert.equal(f.globalWait?.median,7.1)
  assert.equal(f.wait?.median,3.4)
  assert.equal(parseFeed('forecast',{updated_at:at,probabilities:{rounded_24h:15}}).forecast?.p24,undefined)
})

test('banked lifecycle, watch expiry and explicit outage evidence stay distinct from a reset deadline',()=>{
  const {events}=parseFeed('timeline',{events:[
    {id:'q',group:'credits',reset_kind:'banked',banked_state:'arriving',summary:'Rolling out',announced_at:at,
      reason_tags:['compensation'],incident_links:[{evidence:'explicit',incident_id:'safe'}]},
    {id:'s',group:'reset',summary:'Restored',announced_at:at,observed_at:target,observation_result:'reset_observed',
      incident_links:[{evidence:'temporal',incident_id:'unrelated'}]},
  ]})
  assert.equal(events[0].grant,'arriving')
  assert.equal(events[0].confirmed,false)
  assert.equal(events[0].incidentUrl,'https://status.openai.com/incidents/safe')
  assert.equal(events[1].announced,Date.parse(at))
  assert.equal(events[1].observed,true)
  assert.equal(events[1].incidentUrl,undefined)
  const watch=parseFeed('status',{data:{stats:{total:1},active_watch:{level:'strong',text:'Watch',expires_at:target,
    observed_at:at,reset_chance_percent:60,forecast_window:'Next 24 hours'}}}).events[0]
  assert.equal(watch.expires,Date.parse(target))
  assert.equal(watch.target,undefined)
  assert.equal(watch.watchChance,60)
})

test('service timeline shows newest progress first and drops invalid update times and empty messages',()=>{
  const {service}=parseFeed('service',{checked_at:target,current:{codex:'operational'},incidents:[
    {id:'a',name:'Incident',started_at:at,surfaces:['api','cli','api'],status:'resolved',updates:[
      {at,body:'Investigating',status:'investigating'},{at:'-',body:'bad'},{at:target,body:'Fixed',status:'resolved'},{at,body:' '}]},
  ],stats:{explicit_compensation_count:0}})
  const issue=service!.incidents[0]
  assert.deepEqual(issue.surfaces,['api','cli'])
  assert.deepEqual(issue.updates?.map(u=>u.body),['Fixed','Investigating'])
  assert.equal(service?.compensated,0)
})
