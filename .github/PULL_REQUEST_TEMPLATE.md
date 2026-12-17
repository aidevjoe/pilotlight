## Summary / 变更摘要

<!-- Briefly describe what this PR changes and why. / 简要说明本次 PR 的改动内容与原因。 -->

## Related Issue / 关联 Issue

<!-- Closes #123 -->

## Checklist / 提交前检查

- [ ] `npm run check` passes (`build`, `typecheck`, `lint`, `check:sync`, backend & web tests, `script-toolchain`) / 全量质量门禁通过
- [ ] If `ScriptManifest` or `@pilot/script-sdk` changed, synced editor autocomplete (`codeEditorCatalog.ts`), MCP schemas, `docs/scripting/` (`sdk-reference.md` / `manifest.md` + `docs/zh/scripting/`), and `tooling/.agents/skills/` / 如修改了 Manifest 或 SDK，已同步编辑器补全、MCP、文档站 SDK/Manifest 文档与 Skill
- [ ] Updated relevant EN & ZH docs if user-facing behavior, env vars, auth rules, APIs, or SDK changed (`README*.md`, `docs/**/*.md`) / 如涉及用户可见行为、环境变量、鉴权、API 或 SDK 变更，已同步更新中英文文档
- [ ] No secrets, `.runtime/` files, personal IPs, or binary assets committed / 未提交密钥、`.runtime/`、个人 IP 或二进制资产
