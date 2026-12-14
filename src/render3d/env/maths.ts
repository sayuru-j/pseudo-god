export function clamp(input: number, min: number, max: number): number {
  return Math.max(min, Math.min(input, max))
}

export function remapClamp(
  input: number,
  inLow: number,
  inHigh: number,
  outLow: number,
  outHigh: number,
): number {
  const value = ((input - inLow) * (outHigh - outLow)) / (inHigh - inLow) + outLow
  return clamp(
    value,
    outLow < outHigh ? outLow : outHigh,
    outLow > outHigh ? outLow : outHigh,
  )
}
