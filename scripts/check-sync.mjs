import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pilotRoot = path.resolve(__dirname, "..");
const scriptsRepoRoot = path.resolve(pilotRoot, "tooling");
const isHook = process.argv.includes("--hook");

function readText(filePath) {
  return fs.readFileSync(filePath, "utf8");
}

function parseScriptPermissions(typesSrc) {
  const blockMatch = /export type ScriptPermission\s*=\s*([\s\S]*?);/.exec(typesSrc);
  if (!blockMatch?.[1]) return [];
  const matches = [...blockMatch[1].matchAll(/"([a-z0-9_.]+)"/g)];
  return [...new Set(matches.map((m) => m[1]))];
}

function parseContextProps(typesSrc) {
  const blockMatch = /export interface ScriptContext<[\s\S]*?>\s*\{([\s\S]*?)\n\}/.exec(typesSrc);
  if (!blockMatch?.[1]) return [];
  const props = [];
  for (const line of blockMatch[1].split("\n")) {
    const m = /^\s*(?:readonly\s+)?([a-zA-Z0-9_]+)\s*(?:\([^)]*\))?\s*:/.exec(line);
    if (m?.[1]) props.push(m[1]);
  }
  return [...new Set(props)];
}

async function runSyncChecks() {
  const issues = [];
  const typesPath = path.join(pilotRoot, "packages/script-sdk/src/types.ts");
  const dtsSrcPath = path.join(pilotRoot, "packages/script-sdk/src/dts.ts");
  const webDocsPath = path.join(pilotRoot, "apps/web/src/components/scripts/ScriptApiDocs.tsx");

  const typesSrc = readText(typesPath);
  const dtsSrc = readText(dtsSrcPath);
  const webDocsSrc = readText(webDocsPath);

  const permissions = parseScriptPermissions(typesSrc);
  const contextProps = parseContextProps(typesSrc);

  if (permissions.length === 0) {
    issues.push("未能从 packages/script-sdk/src/types.ts 解析 ScriptPermission 列表");
  }
  for (const perm of permissions) {
    if (!dtsSrc.includes(`"${perm}"`) && !dtsSrc.includes(perm)) {
      issues.push(`packages/script-sdk/src/dts.ts 缺少权限定义 "${perm}"`);
    }
  }
  for (const prop of contextProps) {
    if (!webDocsSrc.includes(prop)) {
      issues.push(`apps/web/src/components/scripts/ScriptApiDocs.tsx 未提及 ctx.${prop}`);
    }
  }

  if (fs.existsSync(scriptsRepoRoot)) {
    const validatePath = path.join(scriptsRepoRoot, "tools/validate-manifests.mjs");
    const manifestDocPath = path.join(scriptsRepoRoot, "docs/MANIFEST.md");
    const skillManifestPath = path.join(
      scriptsRepoRoot,
      ".agents/skills/pilotlight-script-dev/references/manifest-guide.md",
    );
    const skillSdkPath = path.join(
      scriptsRepoRoot,
      ".agents/skills/pilotlight-script-dev/references/sdk-cheatsheet.md",
    );
    const targetDtsPath = path.join(scriptsRepoRoot, "sdk-types/index.d.ts");
    const builtSdkPath = path.join(pilotRoot, "packages/script-sdk/dist/index.js");

    for (const file of [validatePath, manifestDocPath, skillManifestPath]) {
      if (!fs.existsSync(file)) continue;
      const content = readText(file);
      for (const perm of permissions) {
        if (!content.includes(perm)) {
          issues.push(`${path.relative(path.dirname(pilotRoot), file)} 缺少权限说明 "${perm}"`);
        }
      }
    }

    if (fs.existsSync(skillSdkPath)) {
      const cheatContent = readText(skillSdkPath);
      for (const prop of contextProps) {
        if (!cheatContent.includes(prop)) {
          issues.push(`${path.relative(path.dirname(pilotRoot), skillSdkPath)} 未覆盖 ctx.${prop}`);
        }
      }
    }

    if (fs.existsSync(builtSdkPath) && fs.existsSync(targetDtsPath)) {
      const sdkMod = await import(pathToFileURL(builtSdkPath).href);
      const wrapped = String(sdkMod.getSdkDts());
      const match = /declare module "@pilot\/script-sdk" \{([\s\S]*?)\n\}\s*$/.exec(wrapped);
      const expectedDts = match
        ? match[1]
            .split("\n")
            .map((line) => (line.startsWith("  ") ? line.slice(2) : line))
            .join("\n")
            .trim()
        : wrapped.trim();
      const actualDts = readText(targetDtsPath).trim();
      if (expectedDts !== actualDts) {
        issues.push(
          "tooling/sdk-types/index.d.ts 与当前 @pilot/script-sdk getSdkDts() 不一致（请先 build 后在 tooling/ 运行 npm run sync:sdk）",
        );
      }
    }
  }

  return { issues, permissions, contextProps };
}

if (isHook) {
  let hookInput = {};
  try {
    const raw = fs.readFileSync(0, "utf8").trim();
    if (raw) hookInput = JSON.parse(raw);
  } catch {
    hookInput = {};
  }

  if (
    hookInput.continuationActive === true ||
    (hookInput.terminationReason && hookInput.terminationReason !== "NO_TOOL_CALL")
  ) {
    console.log(JSON.stringify({ decision: "allow" }));
    process.exit(0);
  }

  const { issues } = await runSyncChecks();
  if (issues.length === 0) {
    console.log(JSON.stringify({ decision: "allow" }));
    process.exit(0);
  }

  console.log(
    JSON.stringify({
      decision: "continue",
      reason: `检测到平台 SDK / 文档 / Skill 存在同步漂移，请补齐后重新运行 npm run check:sync：\n${issues.map((i) => `- ${i}`).join("\n")}`,
    }),
  );
  process.exit(0);
}

const { issues, permissions, contextProps } = await runSyncChecks();
if (issues.length > 0) {
  console.error(`[check:sync] 发现 ${issues.length} 处同步漂移：`);
  for (const issue of issues) {
    console.error(`  - ${issue}`);
  }
  process.exit(1);
}

console.log(
  `[check:sync] 同步检查通过（${permissions.length} 项权限、${contextProps.length} 个 SDK Context 属性、文档与 Skill 均已对齐）`,
);
