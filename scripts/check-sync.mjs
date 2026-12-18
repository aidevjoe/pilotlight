import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pilotRoot = path.resolve(__dirname, "..");
const scriptsRepoRoot = path.resolve(pilotRoot, "tooling");
const isHook = process.argv.includes("--hook");

// 内部调优/覆盖环境变量，无需在 docs/guide/deployment.md 中列出
const INTERNAL_ENV_VARS = new Set(["PILOT_HUMAN_LIKE", "PILOT_READ_TIMEOUT", "PILOT_WEB_DIST_DIR"]);

const FORBIDDEN_DOC_PATTERNS = [
  {
    pattern: /@pilot\/script-toolchain\b/,
    message:
      "Legacy package name @pilot/script-toolchain found (use @pilotlight-dev/script-toolchain)",
  },
  {
    pattern: /`store\.rw`/,
    message: "Invalid permission name store.rw (the correct permission name is kv.rw)",
  },
  {
    pattern: /\btapCenter\s*\(/,
    message: "Example calls nonexistent SDK method tapCenter() (use ctx.device.click instead)",
  },
  {
    pattern: /至少\s*6\s*位|at least\s*6\s*char/i,
    message: "Password minimum length is still documented as 6 characters (actual minimum is 8)",
  },
  {
    pattern: /README\.en\.md\b/,
    message:
      "Legacy filename README.en.md found (English default is README.md, Chinese is README.zh-CN.md)",
  },
  {
    pattern: /\b192\.168\.1\.(?!100\b)\d{1,3}\b/,
    message: "Documentation placeholder IP must consistently use 192.168.1.100 (see AGENTS.md)",
  },
  {
    pattern: /```[^\n]*\n[\s\S]*?\[https?:\/\/[^\]]+\]\(https?:\/\/[^)]+\)[\s\S]*?```/,
    message: "Code block contains unparsed Markdown link syntax (use plain URLs instead)",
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

function parseScriptPlatforms(typesSrc) {
  const blockMatch = /export type ScriptPlatform\s*=\s*([\s\S]*?);/.exec(typesSrc);
  if (!blockMatch?.[1]) return [];
  const matches = [...blockMatch[1].matchAll(/"([a-z0-9_-]+)"/g)];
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

/**
 * Extract top-level property and method names from an interface via TypeScript AST.
 */
function parseInterfaceMembers(typesSrc, interfaceName) {
  const sf = ts.createSourceFile("types.ts", typesSrc, ts.ScriptTarget.ESNext, true);
  const members = [];
  for (const stmt of sf.statements) {
    if (ts.isInterfaceDeclaration(stmt) && stmt.name.text === interfaceName) {
      for (const m of stmt.members) {
        if ((ts.isPropertySignature(m) || ts.isMethodSignature(m)) && m.name) {
          const name = ts.isIdentifier(m.name)
            ? m.name.text
            : ts.isStringLiteral(m.name)
              ? m.name.text
              : null;
          if (name) members.push(name);
        }
      }
    }
  }
  return [...new Set(members)];
}

// Optional metadata fields that do not need to appear in the concise Manifest doc table
const OPTIONAL_MANIFEST_DOC_FIELDS = new Set(["authorUrl", "repository", "icon"]);
// Fields only handled via manifest.json / ZIP install, not passed directly to SaveEditableScriptInput
const SAVE_INPUT_SKIP_MANIFEST_FIELDS = new Set(["id", "entries"]);

function checkManifestFieldSync(typesSrc, dtsSrc, issues) {
  const manifestFields = parseInterfaceMembers(typesSrc, "ScriptManifest");
  if (manifestFields.length === 0) {
    issues.push("Failed to parse ScriptManifest fields from packages/script-sdk/src/types.ts");
    return manifestFields;
  }

  for (const field of manifestFields) {
    if (!dtsSrc.includes(field)) {
      issues.push(`packages/script-sdk/src/dts.ts is missing ScriptManifest field "${field}"`);
    }
  }

  const scriptServicePath = path.join(pilotRoot, "apps/server/src/scripts/script-service.ts");
  if (fs.existsSync(scriptServicePath)) {
    const svcSrc = readText(scriptServicePath);
    for (const field of manifestFields) {
      if (SAVE_INPUT_SKIP_MANIFEST_FIELDS.has(field)) continue;
      if (!svcSrc.includes(field)) {
        issues.push(
          `apps/server/src/scripts/script-service.ts (saveEditableScript) is missing ScriptManifest field "${field}"`,
        );
      }
    }
  }

  const manifestDocFiles = [
    path.join(pilotRoot, "docs/scripting/manifest.md"),
    path.join(pilotRoot, "docs/zh/scripting/manifest.md"),
    ...(fs.existsSync(scriptsRepoRoot)
      ? [
          path.join(
            scriptsRepoRoot,
            ".agents/skills/pilotlight-script-dev/references/manifest-guide.md",
          ),
        ]
      : []),
  ];
  if (manifestDocFiles.length > 0) {
    for (const file of manifestDocFiles) {
      if (!fs.existsSync(file)) continue;
      const content = readText(file);
      for (const field of manifestFields) {
        if (OPTIONAL_MANIFEST_DOC_FIELDS.has(field)) continue;
        if (!content.includes(field)) {
          issues.push(
            `${path.relative(pilotRoot, file)} is missing ScriptManifest field documentation for "${field}"`,
          );
        }
      }
    }
  }
  return manifestFields;
}

const TRACKED_SDK_SUB_INTERFACES = [
  { iface: "DeviceApi", label: "ctx.device" },
  { iface: "ScreenApi", label: "ctx.screen" },
  { iface: "ScriptEnvApi", label: "ctx.env" },
  { iface: "ScriptRunInfo", label: "ctx.run" },
  { iface: "ScriptLogApi", label: "ctx.log" },
  { iface: "ScriptStoreApi", label: "ctx.store" },
  { iface: "HttpApi", label: "ctx.http" },
  { iface: "NotifyApi", label: "ctx.notify" },
  { iface: "ScriptInteractApi", label: "ctx.interact" },
  { iface: "ScriptAiApi", label: "ctx.ai" },
  { iface: "ScriptSshApi", label: "ctx.ssh" },
  { iface: "ScriptCryptoApi", label: "ctx.crypto" },
];

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasSdkMemberReference(content, member) {
  const escaped = escapeRegExp(member);
  return new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`).test(content);
}

function checkSdkSubApiSync(typesSrc, dtsSrc, issues) {
  const sdkDocsEnPath = path.join(pilotRoot, "docs/scripting/sdk-reference.md");
  const sdkDocsZhPath = path.join(pilotRoot, "docs/zh/scripting/sdk-reference.md");
  const editorCatalogPath = path.join(
    pilotRoot,
    "apps/web/src/components/scripts/codeEditorCatalog.ts",
  );
  const skillSdkPath = path.join(
    scriptsRepoRoot,
    ".agents/skills/pilotlight-script-dev/references/sdk-cheatsheet.md",
  );

  const targets = [
    { rel: "packages/script-sdk/src/dts.ts", content: dtsSrc },
    ...(fs.existsSync(editorCatalogPath)
      ? [
          {
            rel: "apps/web/src/components/scripts/codeEditorCatalog.ts",
            content: readText(editorCatalogPath),
          },
        ]
      : []),
    ...(fs.existsSync(sdkDocsEnPath)
      ? [
          {
            rel: "docs/scripting/sdk-reference.md",
            content: readText(sdkDocsEnPath),
          },
        ]
      : []),
    ...(fs.existsSync(sdkDocsZhPath)
      ? [
          {
            rel: "docs/zh/scripting/sdk-reference.md",
            content: readText(sdkDocsZhPath),
          },
        ]
      : []),
    ...(fs.existsSync(skillSdkPath)
      ? [
          {
            rel: "tooling/.agents/skills/pilotlight-script-dev/references/sdk-cheatsheet.md",
            content: readText(skillSdkPath),
          },
        ]
      : []),
  ];

  let totalMembers = 0;
  for (const { iface, label } of TRACKED_SDK_SUB_INTERFACES) {
    const members = parseInterfaceMembers(typesSrc, iface);
    if (members.length === 0) {
      issues.push(`Failed to parse ${iface} members from packages/script-sdk/src/types.ts`);
      continue;
    }
    totalMembers += members.length;
    for (const member of members) {
      for (const target of targets) {
        if (!hasSdkMemberReference(target.content, member)) {
          issues.push(`${target.rel} is missing ${label}.${member} (from ${iface})`);
        }
      }
    }
  }
  return totalMembers;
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

const CHINESE_ONLY_DOCS = new Set();

function toZhDocPath(enPath) {
  return enPath.replace(/\.md$/, ".zh-CN.md");
}

function getBilingualDocPairs() {
  // 1. 仓库内常规双语文档（同目录 *.md <-> *.zh-CN.md，需包含语言切换链接）
  const repoEnDocs = [
    path.join(pilotRoot, "README.md"),
    path.join(pilotRoot, "CONTRIBUTING.md"),
    path.join(pilotRoot, "SECURITY.md"),
    path.join(pilotRoot, "CODE_OF_CONDUCT.md"),
    path.join(pilotRoot, "packages/script-runner/README.md"),
    path.join(pilotRoot, "packages/script-market/SECURITY.md"),
    path.join(pilotRoot, "services/vision-ocr/README.md"),
    path.join(scriptsRepoRoot, "README.md"),
    path.join(scriptsRepoRoot, "template/README.md"),
    ...walkFiles(
      path.join(scriptsRepoRoot, "docs"),
      (_, name) => name.endsWith(".md") && !name.endsWith(".zh-CN.md"),
    ),
  ].filter((p) => fs.existsSync(p));

  const repoPairs = repoEnDocs.map((enPath) => ({
    enPath,
    zhPath: toZhDocPath(enPath),
    requireManualSwitcher: true,
  }));

  // 2. VitePress 文档站双语文档（docs/<path> <-> docs/zh/<path>，由导航栏原生切换语言）
  const docsRoot = path.join(pilotRoot, "docs");
  const siteEnDocs = walkFiles(docsRoot, (full, name) => {
    if (!name.endsWith(".md")) return false;
    const rel = path.relative(docsRoot, full).replaceAll(path.sep, "/");
    if (rel.startsWith("zh/") || rel.startsWith(".vitepress/") || rel.startsWith("public/")) {
      return false;
    }
    return true;
  });

  const sitePairs = siteEnDocs.map((enPath) => {
    const rel = path.relative(docsRoot, enPath);
    return {
      enPath,
      zhPath: path.join(docsRoot, "zh", rel),
      requireManualSwitcher: false,
    };
  });

  return [...repoPairs, ...sitePairs].filter((pair) => {
    const relEn = path.relative(pilotRoot, pair.enPath).replaceAll(path.sep, "/");
    const relZh = path.relative(pilotRoot, pair.zhPath).replaceAll(path.sep, "/");
    return !CHINESE_ONLY_DOCS.has(relEn) && !CHINESE_ONLY_DOCS.has(relZh);
  });
}

function checkEnglishDocLinks(issues) {
  // 英文主文档不得静默链接到中文文档（显式语言切换器除外）
  const englishDocCandidates = getBilingualDocPairs().map((pair) => pair.enPath);

  for (const file of englishDocCandidates) {
    const content = readText(file);
    if (countCjkChars(content) >= 30) {
      issues.push(
        `${path.relative(pilotRoot, file)} should be an English primary doc, but contains ${countCjkChars(content)} CJK characters`,
      );
      continue;
    }

    for (const match of content.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)) {
      const label = match[1] ?? "";
      const rawHref = (match[2] ?? "").trim();
      if (!rawHref || /^(?:https?:|mailto:|#|\/)/i.test(rawHref)) continue;
      const cleanHref = rawHref.split("#")[0]?.split("?")[0] ?? "";
      if (!cleanHref.endsWith(".md")) continue;

      const resolved = path.resolve(path.dirname(file), cleanHref);
      if (!fs.existsSync(resolved)) {
        issues.push(`${path.relative(pilotRoot, file)} has a broken relative link: ${rawHref}`);
        continue;
      }

      const isExplicitZhSwitcher = cleanHref.endsWith(".zh-CN.md") || /中文|zh-CN/i.test(label);
      if (isExplicitZhSwitcher) continue;

      const targetText = readText(resolved);
      if (countCjkChars(targetText) >= 30) {
        issues.push(
          `English doc ${path.relative(pilotRoot, file)} links to Chinese doc ${path.relative(pilotRoot, resolved)} (use the English target or mark it explicitly as a language switcher)`,
        );
      }
    }
  }
}

function checkChineseDocParityAndLinks(issues) {
  const pairs = getBilingualDocPairs();
  for (const { enPath, zhPath, requireManualSwitcher } of pairs) {
    const relEn = path.relative(pilotRoot, enPath);
    const relZh = path.relative(pilotRoot, zhPath);
    if (!fs.existsSync(zhPath)) {
      issues.push(`English doc ${relEn} is missing its Chinese counterpart ${relZh}`);
      continue;
    }

    const enContent = readText(enPath);
    const zhContent = readText(zhPath);
    const enBase = path.basename(enPath);
    const zhBase = path.basename(zhPath);

    if (requireManualSwitcher) {
      if (!enContent.includes(zhBase)) {
        issues.push(`English doc ${relEn} is missing a language switcher link to ${zhBase}`);
      }
      if (!zhContent.includes(enBase)) {
        issues.push(`Chinese doc ${relZh} is missing a language switcher link to ${enBase}`);
      }
    }
    if (countCjkChars(zhContent) < 30) {
      issues.push(
        `Chinese doc ${relZh} has too few CJK characters (${countCjkChars(zhContent)}); it may be untranslated`,
      );
    }

    for (const match of zhContent.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)) {
      const label = match[1] ?? "";
      const rawHref = (match[2] ?? "").trim();
      if (!rawHref || /^(?:https?:|mailto:|#)/i.test(rawHref)) continue;
      const cleanHref = rawHref.split("#")[0]?.split("?")[0] ?? "";
      if (!cleanHref.endsWith(".md")) continue;

      const resolved = path.resolve(path.dirname(zhPath), cleanHref);
      if (!fs.existsSync(resolved)) {
        issues.push(`${relZh} has a broken relative link: ${rawHref}`);
        continue;
      }

      const isExplicitEnSwitcher = /English|\bEN\b/i.test(label);
      if (isExplicitEnSwitcher || cleanHref.endsWith(".zh-CN.md")) continue;

      const siblingZh = toZhDocPath(resolved);
      if (fs.existsSync(siblingZh)) {
        issues.push(
          `Chinese doc ${relZh} links to English doc ${path.relative(pilotRoot, resolved)} (Chinese counterpart ${path.relative(pilotRoot, siblingZh)} exists; update the link to it)`,
        );
      }
    }
  }
}

function checkEnvVarSync(issues) {
  const deploymentDocs = ["docs/guide/deployment.md", "docs/zh/guide/deployment.md"]
    .map((rel) => ({ rel, full: path.join(pilotRoot, rel) }))
    .filter((item) => fs.existsSync(item.full));
  if (deploymentDocs.length > 0) {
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

    for (const { rel, full } of deploymentDocs) {
      const deploymentDoc = readText(full);
      for (const envName of [...envVars].sort()) {
        if (INTERNAL_ENV_VARS.has(envName)) continue;
        if (!deploymentDoc.includes(envName)) {
          issues.push(
            `${rel} is missing documentation for env var ${envName} (if internal-only, add it to INTERNAL_ENV_VARS in scripts/check-sync.mjs)`,
          );
        }
      }
    }
  }

  if (fs.existsSync(scriptsRepoRoot)) {
    const toolingFiles = walkFiles(
      scriptsRepoRoot,
      (_, name) => name.endsWith(".mjs") || name.endsWith(".ts"),
    );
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
          issues.push(`tooling/${rel} is missing documentation for toolchain env var ${envName}`);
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
      issues.push(
        `.nvmrc (${nvmrc}) major version does not match package.json engines.node (${engineSpec})`,
      );
    }
  }

  for (const rel of [
    "README.md",
    "README.zh-CN.md",
    "docs/guide/getting-started.md",
    "docs/zh/guide/getting-started.md",
  ]) {
    const full = path.join(pilotRoot, rel);
    if (!fs.existsSync(full)) continue;
    const content = readText(full);
    if (!content.includes(`>= ${major}`) && !content.includes(`%3E%3D${major}`)) {
      issues.push(`${rel} does not reflect the current minimum Node.js requirement (>= ${major})`);
    }
  }
}

function checkMarkdownTsExamples(issues) {
  const sdkDtsPath = path.join(scriptsRepoRoot, "sdk-types/index.d.ts");
  if (!fs.existsSync(sdkDtsPath)) return;

  const docFiles = [
    "README.md",
    "README.zh-CN.md",
    "docs/scripting/development.md",
    "docs/zh/scripting/development.md",
  ];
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
      fileLabelMap.set(fullPath, `${item.rel} (TS snippet #${item.idx})`);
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
      issues.push(`${label} failed typecheck: ${message}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function checkToolingVersionSync(issues) {
  const pkgPath = path.join(scriptsRepoRoot, "package.json");
  if (!fs.existsSync(pkgPath)) return;
  const rootPkg = JSON.parse(readText(path.join(pilotRoot, "package.json")));
  const pkg = JSON.parse(readText(pkgPath));
  const version = String(pkg.version ?? "");
  if (!version) return;

  const legacyLockPath = path.join(scriptsRepoRoot, "package-lock.json");
  if (fs.existsSync(legacyLockPath)) {
    issues.push(
      "Unexpected tooling/package-lock.json found (tooling is a root workspace; remove the standalone lockfile and use root package-lock.json)",
    );
  }

  const rootLockPath = path.join(pilotRoot, "package-lock.json");
  if (fs.existsSync(rootLockPath)) {
    const rootLock = JSON.parse(readText(rootLockPath));
    const lockToolingVersion = rootLock.packages?.tooling?.version;
    if (lockToolingVersion !== version) {
      issues.push(
        `Root package-lock.json tooling version (${lockToolingVersion ?? "missing"}) does not match tooling/package.json (${version}); run npm install or npm run release:tooling to sync`,
      );
    }
  }

  const rootNodeEngine = String(rootPkg.engines?.node ?? "");
  const toolingNodeEngine = String(pkg.engines?.node ?? "");
  if (rootNodeEngine && toolingNodeEngine !== rootNodeEngine) {
    issues.push(
      `tooling/package.json engines.node (${toolingNodeEngine}) does not match root package.json (${rootNodeEngine})`,
    );
  }
}

/**
 * 提取 Android strings.xml 中的 <string name="..."> 键值映射。
 */
function parseAndroidStringsXml(xmlSrc) {
  const entries = new Map();
  for (const match of xmlSrc.matchAll(/<string\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/string>/g)) {
    const key = match[1];
    const value = (match[2] ?? "").trim();
    if (key) entries.set(key, value);
  }
  return entries;
}

/**
 * 校验多端国际化结构一致性（Web 语言包配对、Android strings.xml 键值对齐、无残留旧构建产物）。
 */
function checkI18nSync(issues) {
  // 1. 检查 Web 语言包目录下 *.en-US.ts 与 *.zh-CN.ts 是否成对存在
  const webLocalesDir = path.join(pilotRoot, "apps/web/src/lib/i18n/locales");
  if (fs.existsSync(webLocalesDir)) {
    const files = fs.readdirSync(webLocalesDir);
    const enBases = new Set(
      files.filter((f) => f.endsWith(".en-US.ts")).map((f) => f.slice(0, -".en-US.ts".length)),
    );
    const zhBases = new Set(
      files.filter((f) => f.endsWith(".zh-CN.ts")).map((f) => f.slice(0, -".zh-CN.ts".length)),
    );
    for (const base of enBases) {
      if (!zhBases.has(base)) {
        issues.push(
          `apps/web/src/lib/i18n/locales/${base}.en-US.ts is missing its Chinese counterpart ${base}.zh-CN.ts`,
        );
      }
    }
    for (const base of zhBases) {
      if (!enBases.has(base)) {
        issues.push(
          `apps/web/src/lib/i18n/locales/${base}.zh-CN.ts is missing its English source ${base}.en-US.ts`,
        );
      }
    }
  }

  // 2. 检查 Android Agent 英文默认资源与中文资源键值完全一致，且默认资源不含中文
  const androidEnPath = path.join(
    pilotRoot,
    "services/android-agent/app/src/main/res/values/strings.xml",
  );
  const androidZhPath = path.join(
    pilotRoot,
    "services/android-agent/app/src/main/res/values-zh-rCN/strings.xml",
  );
  if (fs.existsSync(androidEnPath)) {
    if (!fs.existsSync(androidZhPath)) {
      issues.push(
        "services/android-agent/app/src/main/res/values-zh-rCN/strings.xml is missing (required counterpart for values/strings.xml)",
      );
    } else {
      const enXml = readText(androidEnPath);
      const zhXml = readText(androidZhPath);
      if (countCjkChars(enXml) > 0) {
        issues.push(
          "services/android-agent/app/src/main/res/values/strings.xml should be English-only, but contains CJK characters",
        );
      }
      const enMap = parseAndroidStringsXml(enXml);
      const zhMap = parseAndroidStringsXml(zhXml);
      for (const [key, val] of enMap) {
        if (!val) {
          issues.push(`Android values/strings.xml has empty value for key "${key}"`);
        }
        if (!zhMap.has(key)) {
          issues.push(`Android values-zh-rCN/strings.xml is missing key "${key}"`);
        }
      }
      for (const [key, val] of zhMap) {
        if (!val) {
          issues.push(`Android values-zh-rCN/strings.xml has empty value for key "${key}"`);
        }
        if (!enMap.has(key)) {
          issues.push(
            `Android values-zh-rCN/strings.xml has extra key "${key}" not in values/strings.xml`,
          );
        }
      }
    }
  }

  // 3. 确保 apps/server/dist 中不存在已移除的旧版 i18n 构建产物
  const staleServerI18n = path.join(pilotRoot, "apps/server/dist/i18n.js");
  if (fs.existsSync(staleServerI18n)) {
    issues.push(
      "Stale legacy build artifact apps/server/dist/i18n.js found (remove stale dist/i18n.* files)",
    );
  }
}

/**
 * 校验 Web 控制台 UI 护栏，防止单页漂移：
 * 1) 组件库外部禁止手写 pl-segmented，必须复用 <SegmentedControl>；
 * 2) 页面级 CSS 禁止私有 *-card-divider / *-row-divider / *-action-divider 及局部禁用态规则，
 *    必须复用 primitives.css 中的 .pl-action-divider 与 [data-disabled="true"] .pl-disabled-dim。
 */
function checkWebUiGuardrails(issues) {
  const webSrcDir = path.join(pilotRoot, "apps/web/src");
  const uiPrimitivesDir = path.join(webSrcDir, "components/ui") + path.sep;
  if (fs.existsSync(webSrcDir)) {
    const tsxFiles = walkFiles(
      webSrcDir,
      (full, name) =>
        name.endsWith(".tsx") && !name.endsWith(".test.tsx") && !full.startsWith(uiPrimitivesDir),
    );
    for (const file of tsxFiles) {
      const content = readText(file);
      if (/\bpl-segmented(?:-btn)?\b/.test(content)) {
        issues.push(
          `${path.relative(pilotRoot, file)}: hand-rolled "pl-segmented" detected (use <SegmentedControl> from components/ui instead)`,
        );
      }
    }
  }

  const pageCssDir = path.join(pilotRoot, "apps/web/src/styles/pages");
  if (fs.existsSync(pageCssDir)) {
    const cssFiles = walkFiles(pageCssDir, (_, name) => name.endsWith(".css"));
    for (const file of cssFiles) {
      const content = readText(file);
      const rel = path.relative(pilotRoot, file);
      const dividerMatch = /\.[a-z0-9-]+-(?:card|row|action)-divider\b/i.exec(content);
      if (dividerMatch) {
        issues.push(
          `${rel}: page-local action divider class "${dividerMatch[0]}" detected (use shared <ActionDivider /> / .pl-action-divider from primitives.css instead)`,
        );
      }
      const dataDisabledMatch = /\[data-disabled\s*=\s*["']true["']\]/.exec(content);
      if (dataDisabledMatch) {
        issues.push(
          `${rel}: page-local disabled-state rule "${dataDisabledMatch[0]}" detected (use shared data-disabled + .pl-disabled-dim / .pl-actions-cell from primitives.css instead)`,
        );
      }
      const modDisabledMatch = /\.[a-z0-9-]+--disabled\b/i.exec(content);
      if (modDisabledMatch) {
        issues.push(
          `${rel}: page-local disabled modifier "${modDisabledMatch[0]}" detected (use shared data-disabled + .pl-disabled-dim from primitives.css instead)`,
        );
      }
    }
  }
}

async function runSyncChecks() {
  const issues = [];
  const typesPath = path.join(pilotRoot, "packages/script-sdk/src/types.ts");
  const dtsSrcPath = path.join(pilotRoot, "packages/script-sdk/src/dts.ts");
  const sdkDocsEnPath = path.join(pilotRoot, "docs/scripting/sdk-reference.md");
  const sdkDocsZhPath = path.join(pilotRoot, "docs/zh/scripting/sdk-reference.md");
  const scriptDevDocPaths = ["docs/scripting/development.md", "docs/zh/scripting/development.md"];

  const typesSrc = readText(typesPath);
  const dtsSrc = readText(dtsSrcPath);
  const sdkDocsEnSrc = readText(sdkDocsEnPath);
  const sdkDocsZhSrc = readText(sdkDocsZhPath);

  const permissions = parseScriptPermissions(typesSrc);
  const platforms = parseScriptPlatforms(typesSrc);
  const contextProps = parseContextProps(typesSrc);

  if (permissions.length === 0) {
    issues.push("Failed to parse ScriptPermission list from packages/script-sdk/src/types.ts");
  }
  if (platforms.length === 0) {
    issues.push("Failed to parse ScriptPlatform list from packages/script-sdk/src/types.ts");
  }
  for (const perm of permissions) {
    if (!dtsSrc.includes(`"${perm}"`) && !dtsSrc.includes(perm)) {
      issues.push(`packages/script-sdk/src/dts.ts is missing permission "${perm}"`);
    }
  }
  for (const rel of scriptDevDocPaths) {
    const full = path.join(pilotRoot, rel);
    if (!fs.existsSync(full)) continue;
    const scriptDevDoc = readText(full);
    for (const perm of permissions) {
      if (!scriptDevDoc.includes(perm)) {
        issues.push(`${rel} is missing permission documentation for "${perm}"`);
      }
    }
  }
  for (const prop of contextProps) {
    if (!sdkDocsEnSrc.includes(prop)) {
      issues.push(`docs/scripting/sdk-reference.md does not mention ctx.${prop}`);
    }
    if (!sdkDocsZhSrc.includes(prop)) {
      issues.push(`docs/zh/scripting/sdk-reference.md does not mention ctx.${prop}`);
    }
  }

  if (fs.existsSync(scriptsRepoRoot)) {
    const constantsPath = path.join(scriptsRepoRoot, "tools/constants.mjs");
    const manifestDocPath = path.join(pilotRoot, "docs/scripting/manifest.md");
    const manifestDocZhPath = path.join(pilotRoot, "docs/zh/scripting/manifest.md");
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

    const requiredSkillFiles = [
      ".agents/skills/pilotlight-script-dev/SKILL.md",
      ".agents/skills/pilotlight-script-dev/scripts/pilot-dev.mjs",
      ".agents/skills/pilotlight-script-dev/references/manifest-guide.md",
      ".agents/skills/pilotlight-script-dev/references/sdk-cheatsheet.md",
      ".agents/skills/pilotlight-script-dev/references/patterns-and-pitfalls.md",
    ];
    for (const rel of requiredSkillFiles) {
      const full = path.join(scriptsRepoRoot, rel);
      if (!fs.existsSync(full)) {
        issues.push(
          `tooling/${rel} is missing (ensure it is not gitignored and is tracked in Git)`,
        );
      }
    }

    const newScriptPath = path.join(scriptsRepoRoot, "tools/new-script.mjs");
    const runLocalPath = path.join(scriptsRepoRoot, "tools/run-local.mjs");
    for (const file of [constantsPath, manifestDocPath, manifestDocZhPath, skillManifestPath]) {
      if (!fs.existsSync(file)) continue;
      const content = readText(file);
      for (const perm of permissions) {
        if (!content.includes(perm)) {
          issues.push(
            `${path.relative(path.dirname(pilotRoot), file)} is missing permission "${perm}"`,
          );
        }
      }
      for (const platform of platforms) {
        if (!content.includes(platform)) {
          issues.push(
            `${path.relative(path.dirname(pilotRoot), file)} is missing platform "${platform}"`,
          );
        }
      }
    }
    for (const file of [newScriptPath, runLocalPath]) {
      if (!fs.existsSync(file)) continue;
      const content = readText(file);
      for (const platform of platforms) {
        if (!content.includes(`"${platform}"`)) {
          issues.push(
            `${path.relative(path.dirname(pilotRoot), file)} does not support platform "${platform}"`,
          );
        }
      }
    }

    if (fs.existsSync(skillSdkPath)) {
      const cheatContent = readText(skillSdkPath);
      for (const prop of contextProps) {
        if (!cheatContent.includes(prop)) {
          issues.push(
            `${path.relative(path.dirname(pilotRoot), skillSdkPath)} does not cover ctx.${prop}`,
          );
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
          "tooling/sdk-types/index.d.ts is out of sync with @pilot/script-sdk getSdkDts() (run npm run build, then npm run sync:sdk in tooling/)",
        );
      }
    }
  }

  const manifestFields = checkManifestFieldSync(typesSrc, dtsSrc, issues);
  const subApiMembers = checkSdkSubApiSync(typesSrc, dtsSrc, issues);
  checkI18nSync(issues);
  checkForbiddenDocPatterns(issues);
  checkEnglishDocLinks(issues);
  checkChineseDocParityAndLinks(issues);
  checkEnvVarSync(issues);
  checkNodeVersionSync(issues);
  checkMarkdownTsExamples(issues);
  checkToolingVersionSync(issues);
  checkWebUiGuardrails(issues);

  return { issues, permissions, contextProps, manifestFields, subApiMembers };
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
      reason: `Detected SDK / docs / Skill sync drift. Fix the following issues and re-run \`npm run check:sync\`:\n${issues.map((i) => `- ${i}`).join("\n")}`,
    }),
  );
  process.exit(0);
}

const { issues, permissions, contextProps, manifestFields, subApiMembers } = await runSyncChecks();
if (issues.length > 0) {
  console.error(`[check:sync] Found ${issues.length} sync drift issue(s):`);
  for (const issue of issues) {
    console.error(`  - ${issue}`);
  }
  process.exit(1);
}

console.log(
  `[check:sync] Sync check passed (${permissions.length} permissions, ${contextProps.length} Context props, ${manifestFields.length} Manifest fields, ${subApiMembers} core SDK sub-members, env vars, bilingual docs, and TS examples aligned)`,
);
