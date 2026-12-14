interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export const STRICT_SEMVER_RE =
  /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const SEMVER_RE =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function isValidSemver(version: string, options?: { allowLeadingV?: boolean }): boolean {
  const trimmed = version.trim();
  if (!trimmed) {
    return false;
  }
  return options?.allowLeadingV ? SEMVER_RE.test(trimmed) : STRICT_SEMVER_RE.test(trimmed);
}

function parseSemver(version: string): ParsedSemver | undefined {
  const match = SEMVER_RE.exec(version.trim());
  if (!match) {
    return undefined;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

function compareIdentifier(a: string, b: string): number {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) {
    const diff = Number(a) - Number(b);
    return diff === 0 ? 0 : diff > 0 ? 1 : -1;
  }
  if (aNum) return -1;
  if (bNum) return 1;
  if (a === b) return 0;
  return a > b ? 1 : -1;
}

/**
 * SemVer 2.0.0 版本比较：
 * - 正式版高于同版本的预发布版（`1.0.0 > 1.0.0-rc.1 > 1.0.0-beta.2 > 1.0.0-alpha.1`）
 * - 忽略 `+build` 构建元数据
 * - 非标准 SemVer 字符串回退到数字感知字典序，确保排序全序稳定
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    return a.localeCompare(b, undefined, { numeric: true });
  }
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.min(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    const cmp = compareIdentifier(aPre[i] ?? "", bPre[i] ?? "");
    if (cmp !== 0) return cmp;
  }
  if (aPre.length === bPre.length) return 0;
  return aPre.length > bPre.length ? 1 : -1;
}
