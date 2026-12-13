import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadLocalEnv } from "./load-env.mjs";

loadLocalEnv(process.cwd());

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(packageRoot, "..");
const outPath = path.join(packageRoot, "sdk-types", "index.d.ts");
const localBuiltPath = path.join(repoRoot, "packages/script-sdk/dist/dts.js");

const args = process.argv.slice(2);
const readArg = (flag) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : undefined;
};
const urlArg =
  readArg("--url") ?? (!fs.existsSync(localBuiltPath) ? process.env.PILOT_URL : undefined);

let dts;
if (urlArg) {
  const baseUrl = urlArg.replace(/\/+$/, "");
  const token = readArg("--token") ?? process.env.PILOT_TOKEN ?? process.env.PILOT_API_TOKEN;
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const endpoint = `${baseUrl}/api/scripts/sdk.d.ts`;
  console.log(`Syncing latest @pilot/script-sdk type declarations from ${endpoint}...`);
  const res = await fetch(endpoint, { headers });
  if (!res.ok) {
    console.error(`Sync failed (HTTP ${res.status}): ${await res.text()}`);
    process.exit(1);
  }
  dts = await res.text();
} else {
  if (!fs.existsSync(localBuiltPath)) {
    console.error(
      `Local build artifact not found at ${path.relative(repoRoot, localBuiltPath)} (run \`npm run build\` from the repository root first)`,
    );
    process.exit(1);
  }
  console.log(
    `Generating type declarations from local build artifact ${path.relative(repoRoot, localBuiltPath)}...`,
  );
  const mod = await import(pathToFileURL(localBuiltPath).href);
  dts = String(mod.getSdkDts());
}

const match = /declare module "@pilot\/script-sdk" \{([\s\S]*?)\n\}\s*$/.exec(dts);
if (!match) {
  console.error("Invalid @pilot/script-sdk declaration format; aborting overwrite.");
  process.exit(1);
}

const body = match[1]
  .split("\n")
  .map((line) => (line.startsWith("  ") ? line.slice(2) : line))
  .join("\n")
  .trim();
if (!body.includes("export function defineScript")) {
  console.error("Type declarations are missing defineScript; aborting overwrite.");
  process.exit(1);
}

const nextContent = `${body}\n`;
fs.mkdirSync(path.dirname(outPath), { recursive: true });
if (fs.existsSync(outPath) && fs.readFileSync(outPath, "utf8") === nextContent) {
  console.log(
    `Type declarations are already up to date -> ${path.relative(repoRoot, outPath)} (${body.length} bytes)`,
  );
} else {
  fs.writeFileSync(outPath, nextContent, "utf8");
  console.log(`Sync complete -> ${path.relative(repoRoot, outPath)} (${body.length} bytes)`);
}
