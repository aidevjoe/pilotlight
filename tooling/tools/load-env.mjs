import fs from "node:fs";
import path from "node:path";

/**
 * Load `.env` and `.env.local` from cwd into process.env without overriding
 * variables already set in the shell environment.
 */
export function loadLocalEnv(cwd = process.cwd()) {
  const candidates = [".env", ".env.local"];
  const fileValues = new Map();

  for (const filename of candidates) {
    const filePath = path.join(cwd, filename);
    if (!fs.existsSync(filePath)) continue;
    const raw = fs.readFileSync(filePath, "utf8");
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const cleaned = line.startsWith("export ") ? line.slice(7).trim() : line;
      const eqIdx = cleaned.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = cleaned.slice(0, eqIdx).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      let val = cleaned.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!val) continue;
      fileValues.set(key, val);
    }
  }

  for (const [key, val] of fileValues) {
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}
