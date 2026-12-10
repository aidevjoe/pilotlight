/**
 * Compare two semver-like version strings (e.g. "1.2.3" vs "1.2.10").
 * Returns > 0 if a > b, < 0 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const cleanA = a.trim().replace(/^v/i, "");
  const cleanB = b.trim().replace(/^v/i, "");
  const pa = cleanA
    .split("-")[0]
    ?.split(".")
    .map((n) => Number.parseInt(n, 10) || 0) ?? [0];
  const pb = cleanB
    .split("-")[0]
    ?.split(".")
    .map((n) => Number.parseInt(n, 10) || 0) ?? [0];
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return cleanA.localeCompare(cleanB);
}
