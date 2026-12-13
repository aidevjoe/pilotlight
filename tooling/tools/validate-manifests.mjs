import fs from "node:fs";
import path from "node:path";
import * as esbuild from "esbuild";

const repoRoot = path.resolve(process.env.PILOTLIGHT_SCRIPTS_ROOT?.trim() || process.cwd());
const scriptsRoot = path.join(repoRoot, "scripts");

const VALID_PERMISSIONS = new Set([
  "device.read",
  "device.input",
  "device.shell",
  "ocr.read",
  "kv.rw",
  "env.read",
  "env.status",
  "notify.send",
  "http.outbound",
]);
const VALID_PLATFORMS = new Set(["android", "ios", "headless"]);
const VALID_MODES = new Set(["manual", "queue", "cooldown", "hybrid"]);
const ID_RE = /^[a-z0-9][a-z0-9._-]*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/;

const errors = [];
const seenIds = new Map();

function fail(file, msg) {
  errors.push(`${path.relative(repoRoot, file)}: ${msg}`);
}

if (!fs.existsSync(scriptsRoot)) {
  console.error("Error: scripts/ directory not found");
  process.exit(1);
}

const dirs = fs
  .readdirSync(scriptsRoot, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => path.join(scriptsRoot, d.name))
  .sort();

let checked = 0;

for (const dir of dirs) {
  const manifestPath = path.join(dir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    continue;
  }
  checked += 1;

  let m;
  try {
    m = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (err) {
    fail(manifestPath, `Failed to parse JSON: ${err instanceof Error ? err.message : String(err)}`);
    continue;
  }

  for (const req of ["id", "name", "version", "entry", "permissions"]) {
    if (m[req] === undefined || m[req] === null || m[req] === "") {
      fail(manifestPath, `Missing required field "${req}"`);
    }
  }

  if (typeof m.id === "string") {
    if (!ID_RE.test(m.id)) {
      fail(
        manifestPath,
        `Invalid script id "${m.id}" (only lowercase letters, digits, dots, underscores, and hyphens are allowed)`,
      );
    } else if (seenIds.has(m.id)) {
      fail(manifestPath, `Duplicate script id "${m.id}" (already defined in ${seenIds.get(m.id)})`);
    } else {
      seenIds.set(m.id, path.relative(repoRoot, manifestPath));
    }
  }

  if (typeof m.version === "string" && !SEMVER_RE.test(m.version)) {
    fail(manifestPath, `Invalid semver version "${m.version}" (expected e.g. 1.0.0)`);
  }

  let entryExists = false;
  let entryAbs = "";
  if (typeof m.entry === "string") {
    entryAbs = path.resolve(dir, m.entry);
    entryExists = fs.existsSync(entryAbs);
    if (!entryExists) {
      fail(manifestPath, `Entry file not found: ${m.entry}`);
    }
  }

  if (!Array.isArray(m.permissions)) {
    fail(manifestPath, "permissions must be an array of strings");
  } else {
    for (const perm of m.permissions) {
      if (!VALID_PERMISSIONS.has(perm)) {
        fail(manifestPath, `Unknown permission "${perm}"`);
      }
    }
  }

  if (m.platforms !== undefined) {
    if (!Array.isArray(m.platforms) || m.platforms.length === 0) {
      fail(manifestPath, "platforms must be a non-empty array (android / ios / headless)");
    } else {
      for (const p of m.platforms) {
        if (!VALID_PLATFORMS.has(p)) {
          fail(manifestPath, `Unsupported platform "${p}"`);
        }
      }
    }
  }

  if (m.triggerMode !== undefined && !VALID_MODES.has(m.triggerMode)) {
    fail(
      manifestPath,
      `Invalid triggerMode "${m.triggerMode}" (expected manual|queue|cooldown|hybrid)`,
    );
  }
  if (
    m.accountEnv !== undefined &&
    (typeof m.accountEnv !== "string" ||
      !/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(m.accountEnv.trim()))
  ) {
    fail(manifestPath, `Invalid environment variable name in accountEnv: "${String(m.accountEnv)}"`);
  }
  if (m.allowedEnv !== undefined) {
    if (
      !Array.isArray(m.allowedEnv) ||
      m.allowedEnv.some(
        (n) => typeof n !== "string" || !/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(n.trim()),
      )
    ) {
      fail(manifestPath, "allowedEnv must be an array of valid environment variable names");
    }
  }
  const needsEnvAllowlist =
    Array.isArray(m.permissions) &&
    (m.permissions.includes("env.read") || m.permissions.includes("env.status"));
  const hasAnyAllowedEnv =
    (typeof m.accountEnv === "string" && m.accountEnv.trim().length > 0) ||
    (Array.isArray(m.allowedEnv) && m.allowedEnv.length > 0) ||
    (Array.isArray(m.entries) &&
      m.entries.some(
        (e) =>
          (typeof e?.accountEnv === "string" && e.accountEnv.trim().length > 0) ||
          (Array.isArray(e?.allowedEnv) && e.allowedEnv.length > 0),
      ));
  if (needsEnvAllowlist && !hasAnyAllowedEnv) {
    fail(
      manifestPath,
      "Declaring env.read or env.status permission requires an accountEnv or allowedEnv allowlist",
    );
  }

  if (m.entries !== undefined) {
    if (!Array.isArray(m.entries) || m.entries.length === 0) {
      fail(manifestPath, "entries must be a non-empty array when specified");
    } else {
      const entryIds = new Set();
      for (const [idx, item] of m.entries.entries()) {
        if (!item?.id || typeof item.id !== "string") {
          fail(manifestPath, `entries[${idx}] is missing a string id`);
        } else if (entryIds.has(item.id)) {
          fail(manifestPath, `entries[${idx}] has duplicate id "${item.id}"`);
        } else {
          entryIds.add(item.id);
        }
        if (!item?.name || typeof item.name !== "string") {
          fail(manifestPath, `entries[${idx}] is missing name`);
        }
        if (item.exportName !== undefined && !/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(item.exportName)) {
          fail(
            manifestPath,
            `entries[${idx}] exportName "${item.exportName}" is not a valid JS identifier`,
          );
        }
        if (item.triggerMode !== undefined && !VALID_MODES.has(item.triggerMode)) {
          fail(manifestPath, `entries[${idx}] has invalid triggerMode "${item.triggerMode}"`);
        }
        if (
          item.accountEnv !== undefined &&
          (typeof item.accountEnv !== "string" ||
            !/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(item.accountEnv.trim()))
        ) {
          fail(
            manifestPath,
            `entries[${idx}] has invalid environment variable name in accountEnv: "${String(item.accountEnv)}"`,
          );
        }
        if (item.allowedEnv !== undefined) {
          if (
            !Array.isArray(item.allowedEnv) ||
            item.allowedEnv.some(
              (n) => typeof n !== "string" || !/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(n.trim()),
            )
          ) {
            fail(
              manifestPath,
              `entries[${idx}] allowedEnv must be an array of valid environment variable names`,
            );
          }
        }
        if (item.platforms !== undefined) {
          if (
            !Array.isArray(item.platforms) ||
            item.platforms.some((p) => !VALID_PLATFORMS.has(p))
          ) {
            fail(manifestPath, `entries[${idx}] platforms contains an unsupported value`);
          }
        }
      }

      if (entryExists) {
        try {
          const built = await esbuild.build({
            entryPoints: [entryAbs],
            bundle: true,
            format: "esm",
            platform: "node",
            target: "node24",
            write: false,
            metafile: true,
            external: ["@pilot/script-sdk"],
            logLevel: "silent",
          });
          const exportedNames = new Set(
            Object.values(built.metafile?.outputs ?? {}).flatMap((o) => o.exports ?? []),
          );
          for (const [idx, item] of m.entries.entries()) {
            const targetExport = item.exportName ?? item.id;
            if (!exportedNames.has(targetExport)) {
              fail(
                manifestPath,
                `entries[${idx}] declared export "${targetExport}" was not found in ${m.entry}`,
              );
            }
          }
        } catch (err) {
          fail(
            manifestPath,
            `Failed to analyze entry exports with esbuild: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
  }
}

if (errors.length > 0) {
  console.error(`[validate] Validation failed (${errors.length} issue(s)):`);
  for (const e of errors) {
    console.error(`  - ${e}`);
  }
  process.exit(1);
}

console.log(`[validate] All ${checked} script manifest.json file(s) passed validation`);
