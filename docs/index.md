---
layout: home

hero:
  name: Pilotlight
  text: Multi-Device & Headless Automation Console
  tagline: Self-hosted Android, iOS, and pure Headless script orchestration with L2 sandboxing, BYOK AI vision, remote SSH automation, interactive approvals, and 39-tool MCP integration.
  image:
    src: /logo.svg
    alt: Pilotlight Logo
  actions:
    - theme: brand
      text: Get Started
      link: /guide/getting-started
    - theme: alt
      text: First Script in 5 Min
      link: /scripting/first-script
    - theme: alt
      text: View on GitHub
      link: https://github.com/aidevjoe/pilotlight

features:
  - title: Multi-Device & Pure Headless Modes
    details: Control physical Android (u2.jar + Scrcpy 5.0) and iOS (Swipt) devices from your browser with low-latency casting and offline OCR, or deploy in pure Headless mode with zero phones attached.
  - title: BYOK Managed AI & 39-Tool MCP
    details: Call host-managed OpenAI-compatible text and vision models directly from scripts (ctx.ai.ask / vision / locate) with automatic secret redaction, plus a built-in 39-tool MCP Server and Agent Skill.
  - title: Interactive Scripts & Human-in-the-Loop
    details: Pause device runs for live manual takeover (ctx.waitForHuman), or send interactive approval prompts and dynamic forms (ctx.interact) via PWA Web Push and multi-channel notifications.
  - title: Remote SSH Host Automation
    details: Manage servers and NAS hosts centrally with SHA-256 host-key pinning (TOFU) and script allowlists, and run audited non-interactive commands via ctx.ssh.exec without exposing keys to scripts.
  - title: Zero-Boilerplate Multi-Account & CookieCloud
    details: Declare accountEnv once to run staggered multi-account fan-out with isolated KV storage, batch retries, health tracking, and push/pull CookieCloud credential sync.
  - title: HAR / cURL Importer & TLS Impersonation
    details: Turn browser DevTools cURL or HAR captures into ready-to-run Headless TypeScript scripts in one click, with CookieJar sessions and Chrome/Firefox/OkHttp/iOS18 TLS & HTTP/2 impersonation.
  - title: L2 Sandbox & Capability Gateway
    details: Bundles TypeScript scripts with esbuild and executes them in isolated Node.js --permission subprocesses with explicit capability grants, SSRF protection, and append-only audit logs.
  - title: Flexible Scheduling & Zero External DB
    details: Supports random windows, intervals, Cron, cooldown patrols, bidirectional webhooks, cross-modal headless-to-device recovery, Node 24 built-in SQLite (WAL), and one-click ZIP backups.
---

## Console Preview

<div class="pl-preview-grid">
  <img src="/screenshots/desktop-dark.png" alt="Pilotlight Overview Dark" />
  <img src="/screenshots/desktop-light.png" alt="Pilotlight Overview Light" />
  <img src="/screenshots/workbench-dark.png" alt="Pilotlight Device Workbench Dark" />
  <img src="/screenshots/workbench-light.png" alt="Pilotlight Device Workbench Light" />
</div>
