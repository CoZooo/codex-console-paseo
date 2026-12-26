import type { Price } from './types.ts'

function tier(input:number,cached:number,output:number):Price {
  return {input,cached,output,longContextThreshold:272000,longInput:input*2,longCached:cached*2,longOutput:Number((output*1.5).toFixed(6))}
}

export const standard:Readonly<Record<string,Price>> = {
  'gpt-6.2-sol':tier(2,0.1,10),
  'gpt-6.1-terra':tier(1,0.05,5),
  'gpt-6-luna':tier(0.1,0.01,0.5),
  'gpt-6.3-astra':tier(8,0.40,40),
  'gpt-6.2-astra':tier(8,0.40,40),
  'gpt-6-astra':tier(10,1,50),
  'gpt-6.1-sol':tier(2,0.10,10),
  'gpt-6-sol':tier(2,0.20,10),
  'gpt-5.6-sol':tier(5,0.50,30),
  'gpt-5.6-terra':tier(2,0.20,12),
  'gpt-5.6-luna':tier(0.2,0.02,1.2),
  'gpt-5.5':tier(5,0.5,30),
  'gpt-5.4':tier(2.5,0.25,15),
  'gpt-5.4-mini':{input:0.75,cached:0.075,output:4.5},
  'gpt-5.4-nano':{input:0.20,cached:0.02,output:1.25},
  'gpt-5.3-codex':{input:1.75,cached:0.175,output:14},
  'gpt-5.2-codex':{input:1.75,cached:0.175,output:14},
  'gpt-5.1-codex':{input:1.25,cached:0.125,output:10},
  'gpt-5.2':{input:1.75,cached:0.175,output:14},
  'gpt-5.1':{input:1.25,cached:0.125,output:10},
  'gpt-4.1':{input:2,cached:0.5,output:8},
  'gpt-4.1-mini':{input:0.4,cached:0.1,output:1.6},
  'gpt-4o':{input:2.5,cached:1.25,output:10},
  'gpt-4o-mini':{input:0.15,cached:0.075,output:0.6},
}

export function validModel(name:string) {
  return /^[\p{L}\p{N}][\p{L}\p{N}_./:+() -]{0,255}$/u.test(name)
    && !['prototype','unknown'].includes(name) && !Object.hasOwn(Object.prototype,name)
    && !/\/\/|\b(?:bearer|sk-|api[-_]?key)/i.test(name)
}

export function pricingKey(model:string) {
  const raw = model.trim().toLowerCase()
  // 路由可能含动态供应商 ID。仅定价取末段，归属仍使用请求中的完整路径。
  const name = raw.slice(raw.lastIndexOf('/') + 1).trim()
  if (!/^(?:gpt-|o\d|codex-)/.test(name)) return name
  return name.replace(/(?:[-:]|\s*\()(?:minimal|low|medium|high|xhigh|max)\)?$/,'')
    .replace(/-\d{4}-\d\d-\d\d$/,'')
}

export function reportModel(model:string) {
  const key=pricingKey(model)
  return /^(?:gpt-|o\d|codex-)/.test(key) ? key : model
}

export function consolidatePrices(prices:Record<string,Price>) {
  const result:Record<string,Price>={}
  for(const [name,value] of Object.entries(prices)){
    const key=pricingKey(name)
    if(!validModel(key))continue
    if(!Object.hasOwn(result,key)||key===name) result[key]=value
  }
  return result
}

export function standardPrice(model:string) {
  const name=pricingKey(model)
  return Object.hasOwn(standard,name) ? standard[name] : undefined
}

export function priceFor(model:string, overrides:Record<string,Price>) {
  const key = pricingKey(model)
  return Object.hasOwn(overrides,key) ? overrides[key] : standardPrice(key)
}

export function effectivePrice(row:{model:string;input:number}, overrides:Record<string,Price>) {
  const p=priceFor(row.model,overrides)
  if (!p || ![p.input,p.cached,p.output].every(n=>Number.isFinite(n)&&n>=0)) return
  if (p.longContextThreshold !== undefined && row.input>p.longContextThreshold &&
    p.longInput !== undefined && p.longCached !== undefined && p.longOutput !== undefined) {
    return {input:p.longInput,cached:p.longCached,output:p.longOutput}
  }
  return p
}

export function estimate(row:{model:string;input:number;output:number;cached:number}, overrides:Record<string,Price>) {
  const p=effectivePrice(row,overrides)
  if (p) return ((row.input-row.cached)*p.input+row.cached*p.cached+row.output*p.output)/1000000
}
