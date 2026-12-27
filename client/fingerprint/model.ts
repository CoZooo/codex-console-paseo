import type { FingerprintState, Command } from '../../shared/fingerprint.ts'
import { parseNumbers } from '../../shared/fingerprintNumbers.ts'

export type Dispatch=(action:Command)=>Promise<FingerprintState|undefined>

export function sampleCount(text:string,expected:number) {
  const count=parseNumbers(text).length
  const min=Math.max(80,Math.ceil(expected*0.55))
  return {count,min,valid:count>=min}
}
