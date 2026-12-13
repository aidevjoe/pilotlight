#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadLocalEnv } from "../tools/load-env.mjs";

loadLocalEnv(process.cwd());

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [command, ...args] = process.argv.slice(2);

function run(relativePath, commandArgs = args) {
  const result = spawnSync(
    process.execPath,
    [path.join(packageRoot, relativePath), ...commandArgs],
    {
      cwd: process.cwd(),
      stdio: "inherit",
      env: process.env,
    },
  );
  if (result.error) {
    throw result.error;
  }
  return result.status ?? 1;
}

function installSkill() {
  const source = path.join(packageRoot, ".agents", "skills");
  const target = path.resolve(process.cwd(), ".agents", "skills");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const src = path.join(source, entry.name);
    const dest = path.join(target, entry.name);
    if (entry.isDirectory()) {
      fs.cpSync(src, dest, { recursive: true, force: true });
      console.log(`[skill] Installed ${entry.name} -> ${path.relative(process.cwd(), dest)}`);
    }
  }
  return 0;
}

function doctor() {
  const cwd = process.cwd();
  const scriptsDir = path.join(cwd, "scripts");
  const dtsPath = path.join(packageRoot, "sdk-types", "index.d.ts");
  const pkgPath = path.join(cwd, "package.json");
  let status = 0;
  console.log(`[doctor] Working directory: ${cwd}`);
  console.log(
    `[doctor] Toolchain version: ${JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8")).version}`,
  );
  if (!fs.existsSync(scriptsDir)) {
    console.error("[doctor] Missing scripts/ directory");
    status = 1;
  }
  if (!fs.existsSync(dtsPath)) {
    console.error("[doctor] Missing sdk-types/index.d.ts (SDK type declarations) in toolchain");
    status = 1;
  }
  if (!fs.existsSync(pkgPath)) {
    console.error("[doctor] Missing package.json");
    status = 1;
  }
  if (status === 0) {
    console.log("[doctor] Repository structure OK");
  }
  return status;
}

const commands = {
  init: () => run("tools/init-repo.mjs"),
  new: () => run("tools/new-script.mjs"),
  validate: () => run("tools/validate-manifests.mjs"),
  build: () => {
    const validate = run("tools/validate-manifests.mjs", []);
    if (validate !== 0) return validate;
    return run("tools/build-market.mjs", args);
  },
  "dev:run": () => run("tools/run-local.mjs"),
  "dev:inspect": () =>
    run(".agents/skills/pilotlight-script-dev/scripts/pilot-dev.mjs", ["inspect", ...args]),
  "dev:push": () =>
    run(".agents/skills/pilotlight-script-dev/scripts/pilot-dev.mjs", ["push", ...args]),
  release: () => run("tools/release-script.mjs"),
  "sync-sdk": () => run("tools/sync-sdk-types.mjs"),
  "skill:install": installSkill,
  doctor,
};

if (!command || command === "--help" || command === "-h" || !commands[command]) {
  console.log(`Usage: pilot-scripts <command> [args]

Commands:
  init            Create a new script repository (directory + template + npm install)
  new             Scaffold a new script or multi-entry suite
  validate        Validate all script manifest.json files
  build           Validate and bundle ZIP archives + marketplace index (--flat, --base-url <url>)
  dev:run         Run a script locally without a physical device (mock device or --headless)
  dev:inspect     Capture screenshot and UI/OCR nodes from a connected device
  dev:push        Bundle, install, and run a script on a device or in --headless mode
  release         Bump script version, validate, build, and tag (--check, --push)
  sync-sdk        Sync SDK type declarations from a running Pilotlight server
  skill:install   Install the script-dev Agent Skill into the current repository
  doctor          Verify repository structure
`);
  process.exit(
    command && command !== "--help" && command !== "-h" && !commands[command] ? 1 : 0,
  );
}

try {
  process.exit(commands[command]());
} catch (error) {
  console.error(`[pilot-scripts] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
