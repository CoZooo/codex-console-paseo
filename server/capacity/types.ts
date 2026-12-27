export type Point = {id:string; at:number; resetAt:number; used:number; minutes:number; plan?:string}
export type Usage = {id:string; at:number; startedAt?:number; requestId:string; model:string; input:number; cached:number; output:number; imported?:boolean; relay?:string; plan?:string}
export type Evidence = {points:Point[]; requests:Usage[]}
