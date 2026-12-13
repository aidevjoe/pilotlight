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
const INTERNAL_ENV_VARS = new Set(["PILOT_HUMAN_LIKE", "PILOT_READ_TIMEOUT", "PILOT_WEB_DIST_DIR"]);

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
 * 使用 TypeScript AST 精确提取接口的顶层属性与方法名（零脆弱正则）。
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

// 内部/可选辅助元信息字段，无需强制全部写入 Manifest 简明文档表
const OPTIONAL_MANIFEST_DOC_FIELDS = new Set(["authorUrl", "repository", "icon"]);
// 仅在 manifest.json / ZIP 安装流转、不在单文件编辑器 SaveEditableScriptInput 顶层直接传的字段
const SAVE_INPUT_SKIP_MANIFEST_FIELDS = new Set(["id", "entries"]);

function checkManifestFieldSync(typesSrc, dtsSrc, issues) {
  const manifestFields = parseInterfaceMembers(typesSrc, "ScriptManifest");
  if (manifestFields.length === 0) {
    issues.push("未能从 packages/script-sdk/src/types.ts 解析 ScriptManifest 字段列表");
    return manifestFields;
  }

  for (const field of manifestFields) {
    if (!dtsSrc.includes(field)) {
      issues.push(`packages/script-sdk/src/dts.ts 缺少 ScriptManifest 字段 "${field}"`);
    }
  }

  const scriptServicePath = path.join(pilotRoot, "apps/server/src/scripts/script-service.ts");
  if (fs.existsSync(scriptServicePath)) {
    const svcSrc = readText(scriptServicePath);
    for (const field of manifestFields) {
      if (SAVE_INPUT_SKIP_MANIFEST_FIELDS.has(field)) continue;
      if (!svcSrc.includes(field)) {
        issues.push(
          `apps/server/src/scripts/script-service.ts (saveEditableScript) 缺少 ScriptManifest 字段 "${field}"`,
        );
      }
    }
  }

  if (fs.existsSync(scriptsRepoRoot)) {
    const manifestDocFiles = [
      path.join(scriptsRepoRoot, "docs/MANIFEST.md"),
      path.join(scriptsRepoRoot, "docs/MANIFEST.zh-CN.md"),
      path.join(
        scriptsRepoRoot,
        ".agents/skills/pilotlight-script-dev/references/manifest-guide.md",
      ),
    ];
    for (const file of manifestDocFiles) {
      if (!fs.existsSync(file)) continue;
      const content = readText(file);
      for (const field of manifestFields) {
        if (OPTIONAL_MANIFEST_DOC_FIELDS.has(field)) continue;
        if (!content.includes(field)) {
          issues.push(`${path.relative(pilotRoot, file)} 缺少 ScriptManifest 字段说明 "${field}"`);
        }
      }
    }
  }
  return manifestFields;
}

const TRACKED_SDK_SUB_INTERFACES = [
  { iface: "ScriptEnvApi", label: "ctx.env" },
  { iface: "ScriptRunInfo", label: "ctx.run" },
  { iface: "ScriptLogApi", label: "ctx.log" },
  { iface: "ScriptStoreApi", label: "ctx.store" },
  { iface: "HttpApi", label: "ctx.http" },
  { iface: "NotifyApi", label: "ctx.notify" },
  { iface: "ScriptCryptoApi", label: "ctx.crypto" },
];

function checkSdkSubApiSync(typesSrc, dtsSrc, webDocsSrc, issues) {
  const webDocsEnPath = path.join(
    pilotRoot,
    "apps/web/src/components/scripts/scriptApiDocs.en-US.ts",
  );
  const editorExtPath = path.join(
    pilotRoot,
    "apps/web/src/components/scripts/codeEditorExtensions.ts",
  );
  const skillSdkPath = path.join(
    scriptsRepoRoot,
    ".agents/skills/pilotlight-script-dev/references/sdk-cheatsheet.md",
  );

  const targets = [
    { rel: "packages/script-sdk/src/dts.ts", content: dtsSrc },
    ...(fs.existsSync(editorExtPath)
      ? [
          {
            rel: "apps/web/src/components/scripts/codeEditorExtensions.ts",
            content: readText(editorExtPath),
          },
        ]
      : []),
    { rel: "apps/web/src/components/scripts/ScriptApiDocs.tsx", content: webDocsSrc },
    ...(fs.existsSync(webDocsEnPath)
      ? [
          {
            rel: "apps/web/src/components/scripts/scriptApiDocs.en-US.ts",
            content: readText(webDocsEnPath),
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
      issues.push(`未能从 packages/script-sdk/src/types.ts 解析 ${iface} 成员列表`);
      continue;
    }
    totalMembers += members.length;
    for (const member of members) {
      for (const target of targets) {
        if (!target.content.includes(member)) {
          issues.push(`${target.rel} 缺少 ${label}.${member}（来自 ${iface}）`);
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

// Personal/internal Chinese-only docs excluded from English-first bilingual pairing checks
const CHINESE_ONLY_DOCS = new Set(["docs/ios-airplay-realtime-cast.md"]);

function toZhDocPath(enPath) {
  return enPath.replace(/\.md$/, ".zh-CN.md");
}

function getBilingualDocPairs() {
  const enDocs = [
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
      path.join(pilotRoot, "docs"),
      (_, name) => name.endsWith(".md") && !name.endsWith(".zh-CN.md"),
    ),
    ...walkFiles(
      path.join(scriptsRepoRoot, "docs"),
      (_, name) => name.endsWith(".md") && !name.endsWith(".zh-CN.md"),
    ),
  ].filter((p) => {
    if (!fs.existsSync(p)) return false;
    const rel = path.relative(pilotRoot, p).replaceAll(path.sep, "/");
    return !CHINESE_ONLY_DOCS.has(rel);
  });

  return enDocs.map((enPath) => ({ enPath, zhPath: toZhDocPath(enPath) }));
}

function checkEnglishDocLinks(issues) {
  // English-first public docs must never silently jump to Chinese-only docs (except explicit zh-CN switchers)
  const englishDocCandidates = getBilingualDocPairs().map((pair) => pair.enPath);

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

function checkChineseDocParityAndLinks(issues) {
  const pairs = getBilingualDocPairs();
  for (const { enPath, zhPath } of pairs) {
    const relEn = path.relative(pilotRoot, enPath);
    const relZh = path.relative(pilotRoot, zhPath);
    if (!fs.existsSync(zhPath)) {
      issues.push(`英文文档 ${relEn} 缺少对应的中文文档 ${relZh}`);
      continue;
    }

    const enContent = readText(enPath);
    const zhContent = readText(zhPath);
    const enBase = path.basename(enPath);
    const zhBase = path.basename(zhPath);

    if (!enContent.includes(zhBase)) {
      issues.push(`英文文档 ${relEn} 缺少指向中文版 ${zhBase} 的语言切换链接`);
    }
    if (!zhContent.includes(enBase)) {
      issues.push(`中文文档 ${relZh} 缺少指向英文版 ${enBase} 的语言切换链接`);
    }
    if (countCjkChars(zhContent) < 30) {
      issues.push(`中文文档 ${relZh} 中文字符过少（${countCjkChars(zhContent)} 字），疑似未翻译`);
    }

    for (const match of zhContent.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)) {
      const label = match[1] ?? "";
      const rawHref = (match[2] ?? "").trim();
      if (!rawHref || /^(?:https?:|mailto:|#)/i.test(rawHref)) continue;
      const cleanHref = rawHref.split("#")[0]?.split("?")[0] ?? "";
      if (!cleanHref.endsWith(".md")) continue;

      const resolved = path.resolve(path.dirname(zhPath), cleanHref);
      if (!fs.existsSync(resolved)) {
        issues.push(`${relZh} 包含无效相对链接: ${rawHref}`);
        continue;
      }

      const isExplicitEnSwitcher = /English|\bEN\b/i.test(label);
      if (isExplicitEnSwitcher || cleanHref.endsWith(".zh-CN.md")) continue;

      const siblingZh = toZhDocPath(resolved);
      if (fs.existsSync(siblingZh)) {
        issues.push(
          `中文文档 ${relZh} 链接到了英文文档 ${path.relative(pilotRoot, resolved)}（存在对应中文版 ${path.relative(pilotRoot, siblingZh)}，请改为中文链接）`,
        );
      }
    }
  }
}

function checkEnvVarSync(issues) {
  const deploymentDocs = ["docs/deployment.md", "docs/deployment.zh-CN.md"]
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
            `${rel} 缺少环境变量说明 ${envName}（如属内部调优变量请加入 scripts/check-sync.mjs 的 INTERNAL_ENV_VARS）`,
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

  for (const rel of [
    "README.md",
    "README.zh-CN.md",
    "docs/getting-started.md",
    "docs/getting-started.zh-CN.md",
  ]) {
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

  const docFiles = [
    "README.md",
    "README.zh-CN.md",
    "docs/script-development.md",
    "docs/script-development.zh-CN.md",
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
  const rootPkg = JSON.parse(readText(path.join(pilotRoot, "package.json")));
  const pkg = JSON.parse(readText(pkgPath));
  const version = String(pkg.version ?? "");
  if (!version) return;

  const legacyLockPath = path.join(scriptsRepoRoot, "package-lock.json");
  if (fs.existsSync(legacyLockPath)) {
    issues.push(
      "检测到多余的 tooling/package-lock.json（tooling 已并入根仓 workspaces，请删除该独立锁文件并统一使用根 package-lock.json）",
    );
  }

  const rootLockPath = path.join(pilotRoot, "package-lock.json");
  if (fs.existsSync(rootLockPath)) {
    const rootLock = JSON.parse(readText(rootLockPath));
    const lockToolingVersion = rootLock.packages?.tooling?.version;
    if (lockToolingVersion !== version) {
      issues.push(
        `根 package-lock.json 中 tooling 版本 (${lockToolingVersion ?? "缺失"}) 与 tooling/package.json (${version}) 不一致（请运行 npm install 或 npm run release:tooling 同步）`,
      );
    }
  }

  const rootNodeEngine = String(rootPkg.engines?.node ?? "");
  const toolingNodeEngine = String(pkg.engines?.node ?? "");
  if (rootNodeEngine && toolingNodeEngine !== rootNodeEngine) {
    issues.push(
      `tooling/package.json engines.node (${toolingNodeEngine}) 与根 package.json (${rootNodeEngine}) 不一致`,
    );
  }
}

async function runSyncChecks() {
  const issues = [];
  const typesPath = path.join(pilotRoot, "packages/script-sdk/src/types.ts");
  const dtsSrcPath = path.join(pilotRoot, "packages/script-sdk/src/dts.ts");
  const webDocsPath = path.join(pilotRoot, "apps/web/src/components/scripts/ScriptApiDocs.tsx");
  const scriptDevDocPaths = ["docs/script-development.md", "docs/script-development.zh-CN.md"];

  const typesSrc = readText(typesPath);
  const dtsSrc = readText(dtsSrcPath);
  const webDocsSrc = readText(webDocsPath);

  const permissions = parseScriptPermissions(typesSrc);
  const platforms = parseScriptPlatforms(typesSrc);
  const contextProps = parseContextProps(typesSrc);

  if (permissions.length === 0) {
    issues.push("未能从 packages/script-sdk/src/types.ts 解析 ScriptPermission 列表");
  }
  if (platforms.length === 0) {
    issues.push("未能从 packages/script-sdk/src/types.ts 解析 ScriptPlatform 列表");
  }
  for (const perm of permissions) {
    if (!dtsSrc.includes(`"${perm}"`) && !dtsSrc.includes(perm)) {
      issues.push(`packages/script-sdk/src/dts.ts 缺少权限定义 "${perm}"`);
    }
  }
  for (const rel of scriptDevDocPaths) {
    const full = path.join(pilotRoot, rel);
    if (!fs.existsSync(full)) continue;
    const scriptDevDoc = readText(full);
    for (const perm of permissions) {
      if (!scriptDevDoc.includes(perm)) {
        issues.push(`${rel} 缺少权限说明 "${perm}"`);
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
    const manifestDocZhPath = path.join(scriptsRepoRoot, "docs/MANIFEST.zh-CN.md");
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
        issues.push(`tooling/${rel} 缺失（请确认未被 .gitignore 忽略且已纳入 Git 版本控制）`);
      }
    }

    const newScriptPath = path.join(scriptsRepoRoot, "tools/new-script.mjs");
    const runLocalPath = path.join(scriptsRepoRoot, "tools/run-local.mjs");
    for (const file of [validatePath, manifestDocPath, manifestDocZhPath, skillManifestPath]) {
      if (!fs.existsSync(file)) continue;
      const content = readText(file);
      for (const perm of permissions) {
        if (!content.includes(perm)) {
          issues.push(`${path.relative(path.dirname(pilotRoot), file)} 缺少权限说明 "${perm}"`);
        }
      }
      for (const platform of platforms) {
        if (!content.includes(platform)) {
          issues.push(`${path.relative(path.dirname(pilotRoot), file)} 缺少平台说明 "${platform}"`);
        }
      }
    }
    for (const file of [newScriptPath, runLocalPath]) {
      if (!fs.existsSync(file)) continue;
      const content = readText(file);
      for (const platform of platforms) {
        if (!content.includes(`"${platform}"`)) {
          issues.push(`${path.relative(path.dirname(pilotRoot), file)} 未支持平台 "${platform}"`);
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

  const manifestFields = checkManifestFieldSync(typesSrc, dtsSrc, issues);
  const subApiMembers = checkSdkSubApiSync(typesSrc, dtsSrc, webDocsSrc, issues);
  checkForbiddenDocPatterns(issues);
  checkEnglishDocLinks(issues);
  checkChineseDocParityAndLinks(issues);
  checkEnvVarSync(issues);
  checkNodeVersionSync(issues);
  checkMarkdownTsExamples(issues);
  checkToolingVersionSync(issues);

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
      reason: `检测到平台 SDK / 文档 / Skill 存在同步漂移，请补齐后重新运行 npm run check:sync：\n${issues.map((i) => `- ${i}`).join("\n")}`,
    }),
  );
  process.exit(0);
}

const { issues, permissions, contextProps, manifestFields, subApiMembers } = await runSyncChecks();
if (issues.length > 0) {
  console.error(`[check:sync] 发现 ${issues.length} 处同步漂移：`);
  for (const issue of issues) {
    console.error(`  - ${issue}`);
  }
  process.exit(1);
}

console.log(
  `[check:sync] 同步检查通过（${permissions.length} 项权限、${contextProps.length} 个 Context 属性、${manifestFields.length} 个 Manifest 字段、${subApiMembers} 个核心 SDK 子成员、环境变量、双语文档与 TS 示例均已对齐）`,
);
