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
  const result = spawnSync(process.execPath, [path.join(packageRoot, relativePath), ...commandArgs], {
    cwd: process.cwd(),
    stdio: "inherit",
    env: process.env,
  });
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
      console.log(`[skill] 已安装 ${entry.name} -> ${path.relative(process.cwd(), dest)}`);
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
  console.log(`[doctor] 工作目录: ${cwd}`);
  console.log(`[doctor] 工具链版本: ${JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8")).version}`);
  if (!fs.existsSync(scriptsDir)) {
    console.error("[doctor] 缺少 scripts/ 目录");
    status = 1;
  }
  if (!fs.existsSync(dtsPath)) {
    console.error("[doctor] 工具链内缺少 sdk-types/index.d.ts（SDK 类型声明）");
    status = 1;
  }
  if (!fs.existsSync(pkgPath)) {
    console.error("[doctor] 缺少 package.json");
    status = 1;
  }
  if (status === 0) {
    console.log("[doctor] 仓库结构正常");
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
  "dev:inspect": () => run(".agents/skills/pilotlight-script-dev/scripts/pilot-dev.mjs", ["inspect", ...args]),
  "dev:push": () => run(".agents/skills/pilotlight-script-dev/scripts/pilot-dev.mjs", ["push", ...args]),
  release: () => run("tools/release-script.mjs"),
  "sync-sdk": () => run("tools/sync-sdk-types.mjs"),
  "skill:install": installSkill,
  adopt: () => run("tools/adopt-repo.mjs"),
  doctor,
};

if (!command || command === "--help" || command === "-h" || !commands[command]) {
  console.log(`用法: pilot-scripts <command> [args]

命令:
  init            新建脚本仓库（建目录 + 复制模板 + 安装依赖）
  new             新建脚本 / 多入口套件
  validate        校验所有 manifest.json
  build           校验并打包 ZIP + 市场索引（支持 --flat、--base-url <url>）
  dev:run         零真机本地模拟试跑（支持真机 Mock 与 --headless 无设备模式）
  dev:inspect     真机读屏取样
  dev:push        推送到真机或 --headless 无设备模式并运行
  release         升级脚本版本号、校验打包并打标签（支持 --check、--push）
  sync-sdk        从运行中的平台同步 SDK 类型声明
  skill:install   把脚本开发 Skill 安装到当前仓库
  adopt           接入工具链包（默认只检查，--apply 才写）
  doctor          检查仓库结构
`);
  process.exit(command && !commands[command] ? 1 : 0);
}

try {
  process.exit(commands[command]());
} catch (error) {
  console.error(`[pilot-scripts] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
