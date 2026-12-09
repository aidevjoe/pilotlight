import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pilotRoot = path.resolve(__dirname, "..");
const scriptsRepoRoot = path.resolve(pilotRoot, "tooling");
const isHook = process.argv.includes("--hook");

// Internal tuning/override env vars that do not need to be listed in docs/deployment.md
const INTERNAL_ENV_VARS = new Set([
  "PILOT_HUMAN_LIKE",
  "PILOT_READ_TIMEOUT",
  "PILOT_SWIPT_DEVICE",
  "PILOT_WEB_DIST_DIR",
]);

const FORBIDDEN_DOC_PATTERNS = [
  {
    pattern: /@pilot\/script-toolchain\b/,
    message: "残留旧工具链包名 @pilot/script-toolchain（应使用 @pilotlight-dev/script-toolchain）",
  },
  {
    pattern: /`store\.rw`/,
    message: "权限名写错为 store.rw（正确权限名为 kv.rw）",
  },
  {
    pattern: /\btapCenter\s*\(/,
    message: "示例调用了不存在的 SDK 方法 tapCenter()（应使用 ctx.device.click）",
  },
  {
    pattern: /至少\s*6\s*位|at least\s*6\s*char/i,
    message: "密码长度仍写为 6 位（实际最小长度为 8 位）",
  },
  {
    pattern: /README\.en\.md\b/,
    message: "残留旧文件名 README.en.md（英文默认页已统一为 README.md，中文页为 README.zh-CN.md）",
  },
  {
    pattern: /\b192\.168\.1\.(?!100\b)\d{1,3}\b/,
    message: "文档占位 IP 应统一使用 192.168.1.100（见 AGENTS.md）",
  },
  {
    pattern: /```[^\n]*\n[\s\S]*?\[https?:\/\/[^\]]+\]\(https?:\/\/[^)]+\)[\s\S]*?```/,
    message: "代码块内包含未解析的 Markdown 链接语法（请改为纯文本 URL）",
  },
];

function readText(filePath) {
  return fs.readFileSync(filePath, "utf8");
}

function countCjkChars(text) {
  return (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
}

function walkFiles(dir, predicate, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, predicate, out);
    } else if (entry.isFile() && predicate(full, entry.name)) {
      out.push(full);
    }
  }
  return out;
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
    const m = /^ {2}(?:readonly\s+)?([a-zA-Z0-9_]+)\s*(?:\(|:)/.exec(line);
    if (m?.[1]) props.push(m[1]);
  }
  return [...new Set(props)];
}

function checkForbiddenDocPatterns(issues) {
  const targets = [
    path.join(pilotRoot, "README.md"),
    path.join(pilotRoot, "README.zh-CN.md"),
    ...walkFiles(path.join(pilotRoot, "docs"), (_, name) => name.endsWith(".md")),
    ...walkFiles(
      scriptsRepoRoot,
      (_, name) => name.endsWith(".md") || name.endsWith(".mjs") || name.endsWith(".json"),
    ),
  ].filter((p) => fs.existsSync(p));

  for (const file of targets) {
    const content = readText(file);
    for (const rule of FORBIDDEN_DOC_PATTERNS) {
      if (rule.pattern.test(content)) {
        issues.push(`${path.relative(pilotRoot, file)}: ${rule.message}`);
      }
    }
  }
}

function checkEnglishDocLinks(issues) {
  // English-first public docs must never silently jump to Chinese-only docs (except explicit zh-CN switchers)
  const englishDocCandidates = [
    path.join(pilotRoot, "README.md"),
    path.join(scriptsRepoRoot, "README.md"),
    path.join(scriptsRepoRoot, "template/README.md"),
    ...walkFiles(path.join(pilotRoot, "docs"), (_, name) => name.endsWith(".md")),
    ...walkFiles(path.join(scriptsRepoRoot, "docs"), (_, name) => name.endsWith(".md")),
  ].filter((p) => fs.existsSync(p));

  for (const file of englishDocCandidates) {
    const content = readText(file);
    if (countCjkChars(content) >= 30) {
      issues.push(
        `${path.relative(pilotRoot, file)} 应为英文主文档，但检测到大量中文字符（${countCjkChars(content)} 字）`,
      );
      continue;
    }

    for (const match of content.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)) {
      const label = match[1] ?? "";
      const rawHref = (match[2] ?? "").trim();
      if (!rawHref || /^(?:https?:|mailto:|#)/i.test(rawHref)) continue;
      const cleanHref = rawHref.split("#")[0]?.split("?")[0] ?? "";
      if (!cleanHref.endsWith(".md")) continue;

      const resolved = path.resolve(path.dirname(file), cleanHref);
      if (!fs.existsSync(resolved)) {
        issues.push(`${path.relative(pilotRoot, file)} 包含无效相对链接: ${rawHref}`);
        continue;
      }

      const isExplicitZhSwitcher = cleanHref.endsWith(".zh-CN.md") || /中文|zh-CN/i.test(label);
      if (isExplicitZhSwitcher) continue;

      const targetText = readText(resolved);
      if (countCjkChars(targetText) >= 30) {
        issues.push(
          `英文文档 ${path.relative(pilotRoot, file)} 链接到了中文文档 ${path.relative(pilotRoot, resolved)}（请改用英文目标文档或显式标注语言切换）`,
        );
      }
    }
  }
}

function checkEnvVarSync(issues) {
  const deploymentPath = path.join(pilotRoot, "docs/deployment.md");
  if (fs.existsSync(deploymentPath)) {
    const deploymentDoc = readText(deploymentPath);

    const srcFiles = [
      ...walkFiles(path.join(pilotRoot, "apps"), (full, name) => {
        if (!name.endsWith(".ts") && !name.endsWith(".tsx")) return false;
        return !full.includes(`${path.sep}test${path.sep}`) && !name.endsWith(".test.ts");
      }),
      ...walkFiles(path.join(pilotRoot, "packages"), (full, name) => {
        if (!name.endsWith(".ts") && !name.endsWith(".tsx")) return false;
        return !full.includes(`${path.sep}test${path.sep}`) && !name.endsWith(".test.ts");
      }),
      ...walkFiles(path.join(pilotRoot, "scripts"), (full, name) => {
        if (full === path.join(pilotRoot, "scripts", "check-sync.mjs")) return false;
        return name.endsWith(".mjs") || name.endsWith(".ts") || name.endsWith(".sh");
      }),
    ];

    const envVars = new Set();
    for (const file of srcFiles) {
      const content = readText(file);
      for (const match of content.matchAll(/process\.env\.(PILOT_[A-Z0-9_]+)/g)) {
        if (match[1]) envVars.add(match[1]);
      }
      if (file.endsWith(".sh")) {
        for (const match of content.matchAll(/\$\{?(PILOT_[A-Z0-9_]+)\b/g)) {
          if (match[1]) envVars.add(match[1]);
        }
      }
    }

    for (const envName of [...envVars].sort()) {
      if (INTERNAL_ENV_VARS.has(envName)) continue;
      if (!deploymentDoc.includes(envName)) {
        issues.push(
          `docs/deployment.md 缺少环境变量说明 ${envName}（如属内部调优变量请加入 scripts/check-sync.mjs 的 INTERNAL_ENV_VARS）`,
        );
      }
    }
  }

  if (fs.existsSync(scriptsRepoRoot)) {
    const toolingFiles = walkFiles(scriptsRepoRoot, (full, name) => {
      if (full.includes(`${path.sep}baseline${path.sep}`)) return false;
      return name.endsWith(".mjs") || name.endsWith(".ts");
    });
    const toolingEnvVars = new Set();
    for (const file of toolingFiles) {
      const content = readText(file);
      for (const match of content.matchAll(/process\.env\.(PILOT_[A-Z0-9_]+)/g)) {
        if (match[1]) toolingEnvVars.add(match[1]);
      }
    }

    for (const rel of ["README.md", "README.zh-CN.md"]) {
      const docPath = path.join(scriptsRepoRoot, rel);
      if (!fs.existsSync(docPath)) continue;
      const docContent = readText(docPath);
      for (const envName of [...toolingEnvVars].sort()) {
        if (INTERNAL_ENV_VARS.has(envName)) continue;
        if (!docContent.includes(envName)) {
          issues.push(`tooling/${rel} 缺少工具链环境变量说明 ${envName}`);
        }
      }
    }
  }
}

function checkNodeVersionSync(issues) {
  const pkg = JSON.parse(readText(path.join(pilotRoot, "package.json")));
  const engineSpec = String(pkg.engines?.node ?? "");
  const majorMatch = /(\d+)/.exec(engineSpec);
  if (!majorMatch?.[1]) return;
  const major = majorMatch[1];

  const nvmrcPath = path.join(pilotRoot, ".nvmrc");
  if (fs.existsSync(nvmrcPath)) {
    const nvmrc = readText(nvmrcPath).trim();
    if (!nvmrc.startsWith(major)) {
      issues.push(`.nvmrc (${nvmrc}) 与 package.json engines.node (${engineSpec}) 主版本不一致`);
    }
  }

  for (const rel of ["README.md", "README.zh-CN.md", "docs/getting-started.md"]) {
    const full = path.join(pilotRoot, rel);
    if (!fs.existsSync(full)) continue;
    const content = readText(full);
    if (!content.includes(`>= ${major}`) && !content.includes(`%3E%3D${major}`)) {
      issues.push(`${rel} 未反映当前 Node.js 最低版本要求 (>= ${major})`);
    }
  }
}

function checkMarkdownTsExamples(issues) {
  const sdkDtsPath = path.join(scriptsRepoRoot, "sdk-types/index.d.ts");
  if (!fs.existsSync(sdkDtsPath)) return;

  const docFiles = ["README.md", "README.zh-CN.md", "docs/script-development.md"];
  const snippets = [];
  for (const rel of docFiles) {
    const full = path.join(pilotRoot, rel);
    if (!fs.existsSync(full)) continue;
    const content = readText(full);
    let idx = 0;
    for (const match of content.matchAll(/```ts\n([\s\S]*?)```/g)) {
      const code = match[1] ?? "";
      if (!code.includes("@pilot/script-sdk")) continue;
      idx += 1;
      snippets.push({ rel, idx, code });
    }
  }
  if (snippets.length === 0) return;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-doc-check-"));
  try {
    const entryFiles = [];
    const fileLabelMap = new Map();
    for (const item of snippets) {
      const safeName = `${item.rel.replace(/[^a-zA-Z0-9]/g, "_")}_${item.idx}.ts`;
      const fullPath = path.join(tmpDir, safeName);
      fs.writeFileSync(fullPath, item.code, "utf8");
      entryFiles.push(fullPath);
      fileLabelMap.set(fullPath, `${item.rel} (TS 代码块 #${item.idx})`);
    }

    const program = ts.createProgram(entryFiles, {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      baseUrl: pilotRoot,
      paths: {
        "@pilot/script-sdk": [path.relative(pilotRoot, sdkDtsPath)],
      },
    });

    for (const diag of ts.getPreEmitDiagnostics(program)) {
      if (!diag.file || !fileLabelMap.has(diag.file.fileName)) continue;
      const label = fileLabelMap.get(diag.file.fileName);
      const message = ts.flattenDiagnosticMessageText(diag.messageText, "\n");
      issues.push(`${label} 类型检查失败: ${message}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function checkToolingVersionSync(issues) {
  const pkgPath = path.join(scriptsRepoRoot, "package.json");
  if (!fs.existsSync(pkgPath)) return;
  const pkg = JSON.parse(readText(pkgPath));
  const version = String(pkg.version ?? "");
  if (!version) return;

  const lockPath = path.join(scriptsRepoRoot, "package-lock.json");
  if (fs.existsSync(lockPath)) {
    const lock = JSON.parse(readText(lockPath));
    if (lock.version !== version || lock.packages?.[""]?.version !== version) {
      issues.push(
        `tooling/package-lock.json 版本与 tooling/package.json (${version}) 不一致（请使用 npm run release:tooling 同步）`,
      );
    }
  }

  const tplPkgPath = path.join(scriptsRepoRoot, "template/package.json");
  if (fs.existsSync(tplPkgPath)) {
    const tplPkg = JSON.parse(readText(tplPkgPath));
    const tplSpec = tplPkg.devDependencies?.["@pilotlight-dev/script-toolchain"];
    const expectedSpec = `^${version}`;
    if (tplSpec && tplSpec !== expectedSpec) {
      issues.push(
        `tooling/template/package.json 中的 @pilotlight-dev/script-toolchain (${tplSpec}) 与 tooling/package.json (${expectedSpec}) 不一致`,
      );
    }
  }
}

async function runSyncChecks() {
  const issues = [];
  const typesPath = path.join(pilotRoot, "packages/script-sdk/src/types.ts");
  const dtsSrcPath = path.join(pilotRoot, "packages/script-sdk/src/dts.ts");
  const webDocsPath = path.join(pilotRoot, "apps/web/src/components/scripts/ScriptApiDocs.tsx");
  const scriptDevDocPath = path.join(pilotRoot, "docs/script-development.md");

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
  if (fs.existsSync(scriptDevDocPath)) {
    const scriptDevDoc = readText(scriptDevDocPath);
    for (const perm of permissions) {
      if (!scriptDevDoc.includes(perm)) {
        issues.push(`docs/script-development.md 缺少权限说明 "${perm}"`);
      }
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

  checkForbiddenDocPatterns(issues);
  checkEnglishDocLinks(issues);
  checkEnvVarSync(issues);
  checkNodeVersionSync(issues);
  checkMarkdownTsExamples(issues);
  checkToolingVersionSync(issues);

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
  `[check:sync] 同步检查通过（${permissions.length} 项权限、${contextProps.length} 个 SDK Context 属性、环境变量、英文文档跳转与 TS 示例均已对齐）`,
);
