# Pilotlight 平台仓开发规则 (`AGENTS.md`)

## 1. 日常开发与交付门禁

- 任何代码改动交付前，必须通过一站式门禁：
  ```bash
  npm run check
  ```
  （已自动串联 `build`、`typecheck`、`lint`、`check:sync`、后端全量测试与前端 `@pilot/web` 测试。）
- 若存在代码格式告警，运行 `npm run format` 修复后重新校验。
- 首次拉取环境或依赖变更时，使用 `npm run setup`（`npm install && npm run assets:fetch && npm run build`）。
- Git 提交遵循 Conventional Commits（`feat:` / `fix:` / `refactor:` / `docs:` / `chore:`），默认只提交到本地，**除非用户明确要求，不要自动执行 `git push`**。

## 2. 新增或修改对外能力时的强制同步义务

任何涉及 `@pilot/script-sdk`、沙箱权限、`manifest.json` 结构、环境变量、鉴权/密码规则、市场源/网络策略或控制台导航入口的改动，结束前必须完成同步：
1. **SDK / 权限 / 契约变更**：更新 `packages/script-sdk/src/dts.ts`、`apps/web/src/components/scripts/ScriptApiDocs.tsx`，并在 `tooling/` 运行 `npm run sync:sdk`，同步 `tooling/docs/`、`tools/validate-manifests.mjs` 及模板文件；
2. **环境变量 / 鉴权 / 部署变更**：同步更新 `docs/deployment.md` 与 `docs/getting-started.md`；
3. **脚本市场 / 网络策略 / 常见问题变更**：同步更新 `docs/faq.md` 与 `docs/script-development.md`；
4. 确保 `npm run check:sync` 通过（已自动校验权限、SDK Context、废弃词、环境变量、Node 版本与文档内 TS 示例类型）。

## 3. Android 端侧助手（`services/android-agent/`）变更流程

- 修改 `services/android-agent/`（`io.pilotlight.agent`，含 PP-OCRv6 tiny 离线 OCR 与无线 ADB 自动开启）后，运行：
  ```bash
  npm run agent:build
  ```
  该命令会自动编译 `assets/android-agent.apk` 并回写 `assets/manifest.json` 的 `size` 与 `sha256`。
- 二进制资产（`assets/android-agent.apk`、`assets/u2.jar`、`assets/scrcpy-server`、`*.onnx`）均不入 Git；如需公开发布新版 APK，提醒用户上传至对应的 GitHub Release 资产（如 `assets-v1` / 新的 `assets-v*` 标签并同步更新 `scripts/fetch-assets.mjs` 默认标签）。

## 4. 版本发布流程（仅在用户明确要求发版时执行）

- 确保位于 `main` 分支且工作区干净，运行：
  ```bash
  npm run release -- <semver>        # 例如：npm run release -- 0.2.0
  # 如用户明确要求直接推送触发 GHCR 镜像与 GitHub Release：
  npm run release -- <semver> --push
  ```
- 该脚本会自动执行 `npm run check`、更新 `package.json` 版本号、生成 `chore(release): v<semver>` 提交并打注释标签。

## 5. 开源合规与本地数据红线

- 禁止在源码、测试夹具、注释或文档中写入真实个人/局域网 IP、个人设备名/主机名、密钥或第三方商业应用硬编码（统一使用 `192.168.1.100`、`Test-iPhone`、`com.example.shopapp` 等通用占位符）。
- 禁止删除或破坏宿主机本地的 `.runtime/` 数据目录以及 `assets/` 下的运行时二进制文件。
