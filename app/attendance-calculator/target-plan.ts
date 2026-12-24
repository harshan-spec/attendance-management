// Compare the unrounded fraction with the target in hundredths of a percent.
export function getTargetPlan(attended: number, conducted: number, target: number) {
  const units = Math.round(target * 100);
  if (!Number.isSafeInteger(attended) || !Number.isSafeInteger(conducted) ||
      conducted <= 0 || attended < 0 || attended > conducted ||
      !Number.isFinite(target) || target < 0 || target > 100 || units / 100 !== target) return null;

  const scale = BigInt(10000);
  const required = BigInt(units);
  const balance = BigInt(attended) * scale - BigInt(conducted) * required;
  if (balance >= BigInt(0)) {
    return { meets: true, canMiss: units === 0 ? null : balance / required } as const;
  }
  // Each attended period adds to both totals. Round the deficit up to whole periods.
  const gain = scale - required;
  return { meets: false, mustAttend: gain === BigInt(0) ? null : (-balance + gain - BigInt(1)) / gain } as const;
}
