import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@pilot/contracts": path.resolve(rootDir, "packages/contracts/src/index.ts"),
      "@pilot/storage": path.resolve(rootDir, "packages/storage/src/index.ts"),
      "@pilot/u2-client": path.resolve(rootDir, "packages/u2-client/src/index.ts"),
      "@pilot/device-gateway": path.resolve(rootDir, "packages/device-gateway/src/index.ts"),
      "@pilot/core": path.resolve(rootDir, "packages/core/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts"],
  },
});
