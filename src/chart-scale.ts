/** The top of a speed axis: a round number whose half is round too, so no tick reads 62.5. */
export function niceMax(value: number): number {
  const half = value > 150 ? 50 : value > 60 ? 25 : 10;
  return Math.max(half * 2, Math.ceil(value / (half * 2)) * half * 2);
}
