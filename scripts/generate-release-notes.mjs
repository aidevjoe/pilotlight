import { execFileSync } from "node:child_process";
import fs from "node:fs";

const REPO_URL = "https://github.com/aidevjoe/pilotlight";
const args = process.argv.slice(2);
const readArg = (flag) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : undefined;
};

const scope = readArg("--scope") ?? "main";
const targetTag = readArg("--tag") ?? "HEAD";
const outFile = readArg("--out");

const git = (gitArgs) => execFileSync("git", gitArgs, { encoding: "utf8" }).trim();

const pattern = scope === "tooling" ? "tooling-v*" : "v[0-9]*.[0-9]*.[0-9]*";
const tags = git(["tag", "--list", pattern, "--sort=-v:refname"])
  .split(/\r?\n/)
  .map((t) => t.trim())
  .filter(Boolean);
const exactIdx = tags.indexOf(targetTag);
const prevTag = exactIdx !== -1 ? (tags[exactIdx + 1] ?? null) : (tags[0] ?? null);
const range = prevTag ? `${prevTag}..${targetTag}` : targetTag;

const logArgs = ["log", range, "--no-merges", "--pretty=format:%h %s"];
if (scope === "tooling") logArgs.push("--", "tooling");

const rawLog = git(logArgs);
const sections = [
  { title: "Breaking Changes", items: [] },
  { title: "Features", items: [] },
  { title: "Bug Fixes", items: [] },
  { title: "Performance & Refactoring", items: [] },
  { title: "Documentation", items: [] },
  { title: "Maintenance", items: [] },
];
const ignoreRe = /^chore\((?:release|tooling)\):\s*(?:v\d|tooling-v\d|release\b|publish\b)/i;
const convRe = /^([a-z]+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/i;

for (const line of rawLog ? rawLog.split(/\r?\n/) : []) {
  const sp = line.indexOf(" ");
  if (sp <= 0) continue;
  const hash = line.slice(0, sp).trim();
  const subject = line.slice(sp + 1).trim();
  if (!subject || ignoreRe.test(subject)) continue;

  const m = convRe.exec(subject);
  const type = m?.[1]?.toLowerCase() ?? "";
  const sc = m?.[2]?.trim();
  const isBreaking = Boolean(m?.[3]);
  const desc = m?.[4]?.trim() ?? subject;
  const item = sc ? `**${sc}**: ${desc} (\`${hash}\`)` : `${desc} (\`${hash}\`)`;

  if (isBreaking) sections[0].items.push(item);
  else if (type === "feat") sections[1].items.push(item);
  else if (type === "fix") sections[2].items.push(item);
  else if (type === "perf" || type === "refactor") sections[3].items.push(item);
  else if (type === "docs") sections[4].items.push(item);
  else sections[5].items.push(item);
}

const md = [];
for (const sec of sections) {
  if (sec.items.length === 0) continue;
  md.push(`### ${sec.title}`, ...sec.items.map((x) => `- ${x}`), "");
}
if (md.length === 0) {
  md.push("Maintenance release with internal updates.", "");
}
if (prevTag) {
  md.push(`**Full Changelog**: ${REPO_URL}/compare/${prevTag}...${targetTag}`);
}

const output = `${md.join("\n").trimEnd()}\n`;
if (outFile) fs.writeFileSync(outFile, output, "utf8");
else process.stdout.write(output);
