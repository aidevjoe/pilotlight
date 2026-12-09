// 由 public/logo.svg 生成 favicon / PWA 图标：node scripts/generate-icons.mjs
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const pub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");
const logo = await readFile(path.join(pub, "logo.svg"));
const maskable = await readFile(path.join(pub, "logo-maskable.svg"));

const jobs = [
  ["favicon-32.png", logo, 32],
  ["apple-touch-icon.png", maskable, 180],
  ["icon-192.png", logo, 192],
  ["icon-512.png", logo, 512],
  ["icon-maskable-512.png", maskable, 512],
];
for (const [name, svg, size] of jobs) {
  const buf = await sharp(svg, { density: Math.ceil((size / 64) * 72) })
    .resize(size, size)
    .png()
    .toBuffer();
  await writeFile(path.join(pub, name), buf);
  console.log("wrote", name, buf.length);
}
