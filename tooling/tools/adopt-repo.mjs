import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(process.env.PILOTLIGHT_SCRIPTS_ROOT?.trim() || process.cwd());
const apply = process.argv.includes("--apply");
const specArgIndex = process.argv.indexOf("--toolchain-spec");
const toolchainSpec =
  specArgIndex >= 0 && process.argv[specArgIndex + 1]
    ? process.argv[specArgIndex + 1]
    : undefined;

const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"));
const statePath = path.join(repoRoot, ".pilot-scripts.json");
const previous = fs.existsSync(statePath)
  ? JSON.parse(fs.readFileSync(statePath, "utf8"))
  : undefined;
const spec = toolchainSpec ?? previous?.spec ?? `^${pkg.version}`;

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const walk = (current, prefix) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(current, entry.name), rel);
      else if (entry.isFile()) out.push(rel);
    }
  };
  walk(dir, "");
  return out.sort();
}

const sha = (file) =>
  crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

const plan = [];
const owned = [];
const groups = [
  { local: "tools", base: "baseline/tools" },
  { local: "docs", base: "baseline/docs" },
];

for (const group of groups) {
  const localRoot = path.join(repoRoot, group.local);
  const baseRoot = path.join(packageRoot, group.base);
  const localFiles = new Set(listFiles(localRoot));
  const baseFiles = new Set(listFiles(baseRoot));
  for (const rel of new Set([...localFiles, ...baseFiles])) {
    const local = path.join(localRoot, rel);
    const base = path.join(baseRoot, rel);
    const localRel = `${group.local}/${rel}`;
    if (!localFiles.has(rel)) continue;
    if (baseFiles.has(rel) && sha(local) === sha(base)) {
      plan.push({ kind: "delete", target: localRel });
    } else {
      owned.push(localRel);
      plan.push({ kind: "keep", target: localRel });
    }
  }
}

const legacyTsconfig = fs.readFileSync(path.join(packageRoot, "tsconfig.legacy.json"), "utf8");
const localTsconfigPath = path.join(repoRoot, "tsconfig.json");
const newTsconfig = `{
  "extends": "./node_modules/@pilotlight-dev/script-toolchain/tsconfig.base.json",
  "include": ["scripts/**/*.ts"]
}
`;
if (fs.existsSync(localTsconfigPath)) {
  const current = fs.readFileSync(localTsconfigPath, "utf8");
  if (current === newTsconfig) {
    // 已是目标内容
  } else if (current === legacyTsconfig) {
    plan.push({ kind: "write", target: "tsconfig.json" });
  } else {
    owned.push("tsconfig.json");
    plan.push({ kind: "keep", target: "tsconfig.json" });
  }
} else {
  plan.push({ kind: "write", target: "tsconfig.json" });
}

const repoPkgPath = path.join(repoRoot, "package.json");
const repoPkg = JSON.parse(fs.readFileSync(repoPkgPath, "utf8"));
const desiredScripts = {
  new: "pilot-scripts new",
  validate: "pilot-scripts validate",
  typecheck: "tsc --noEmit",
  "dev:run": "pilot-scripts dev:run",
  "dev:inspect": "pilot-scripts dev:inspect",
  "dev:push": "pilot-scripts dev:push",
  build: "pilot-scripts build",
  "sync:sdk": "pilot-scripts sync-sdk",
  "skill:install": "pilot-scripts skill:install",
  check: "npm run validate && npm run typecheck && npm run build",
};
const scriptChanges = Object.entries(desiredScripts).filter(
  ([key, value]) => repoPkg.scripts?.[key] !== value,
);
const currentSpec = repoPkg.devDependencies?.["@pilotlight-dev/script-toolchain"];
const specChange = currentSpec !== spec;
if (scriptChanges.length > 0 || specChange) {
  plan.push({ kind: "merge", target: "package.json" });
}

console.log(`[adopt] 仓库: ${repoRoot}`);
console.log(`[adopt] 工具链版本: ${pkg.version}  依赖声明: ${spec}`);
if (plan.length === 0) {
  console.log("[adopt] 无需变更");
  process.exit(0);
}
for (const item of plan) {
  const label = item.kind === "delete" ? "删除副本" : item.kind === "keep" ? "保留本地文件" : item.kind === "write" ? "写入" : "合并";
  console.log(`  ${label}: ${item.target}`);
}
if (!apply) {
  if (plan.every((item) => item.kind === "keep")) {
    console.log(`[adopt] 无需变更（${plan.length} 个本地文件保留）`);
  } else {
    console.log("[adopt] 仅检查；加 --apply 才会写盘");
  }
  process.exit(0);
}

for (const item of plan) {
  if (item.kind === "delete") {
    fs.unlinkSync(path.join(repoRoot, item.target));
  }
}
if (plan.some((item) => item.kind === "write" && item.target === "tsconfig.json")) {
  fs.writeFileSync(localTsconfigPath, newTsconfig, "utf8");
}
if (plan.some((item) => item.kind === "merge")) {
  repoPkg.scripts = { ...(repoPkg.scripts ?? {}) };
  for (const [key, value] of scriptChanges) repoPkg.scripts[key] = value;
  repoPkg.devDependencies = { ...(repoPkg.devDependencies ?? {}) };
  if (specChange) repoPkg.devDependencies["@pilotlight-dev/script-toolchain"] = spec;
  fs.writeFileSync(repoPkgPath, `${JSON.stringify(repoPkg, null, 2)}\n`, "utf8");
}
fs.writeFileSync(
  path.join(repoRoot, ".pilot-scripts.json"),
  `${JSON.stringify({ toolchain: pkg.version, spec, owned }, null, 2)}\n`,
  "utf8",
);
console.log(`[adopt] 完成；本地保留 ${owned.length} 个文件，记录在 .pilot-scripts.json`);
